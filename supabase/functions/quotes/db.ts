// quotes/db.ts — the Supabase-backed `Db` for engine.ts, plus the few reads that
// only index.ts needs.
//
// Runs with the SERVICE ROLE client. The tables give service_role SELECT only
// (and UPDATE of audited_at), so every change to a correction goes through a SQL
// function that checks the claim in the same transaction
// (supabase/2026-12-quotes.sql, part 11). Nothing here decides anything.
//
// Every database error throws. A caller that must treat an error as "no" (the
// S1 settings check) does so itself.
//
// No Deno APIs; the client is duck-typed so this file has no import.

import type { AuditRow, CorrectionRow, Db, EnginePatch, RivhitDetails, Settings } from './engine.ts'

// deno-lint-ignore no-explicit-any
type Sb = any

const CORRECTION_COLS =
  'id,kind,source_number,customer_id,customer_name,base_hash,base_snapshot,lines,total_nis,comments,status,request_ref,' +
  'order_marker,new_payload,expected,new_started_at,new_number,cancel_ref,cancel_started_at,claim_token,claimed_at,' +
  'attempts,last_error,created_at,version'

/** More than one night can check (index.ts). Also keeps the answer under PostgREST's 1,000 row limit. */
const AUDIT_ROWS = 400

/** `where` and `code` are safe to log. The message may hold values, so it is not. */
export class DbError extends Error {
  where: string
  code: string
  constructor(where: string, error: { message?: string; code?: string } | null) {
    super(`${where}: ${error?.message ?? 'unknown db error'}`.slice(0, 300))
    this.name = 'DbError'
    this.where = where
    this.code = String(error?.code ?? '')
  }
}

export interface DbOpts {
  /** The person whose click started this run; written into the events. */
  triggeredBy?: string | null
  /** With the server switch off, the runner only releases rows a crashed run left in `sending`. */
  envOff?: boolean
}

export function supabaseDb(admin: Sb, opts: DbOpts = {}): Db {
  async function rpc(fn: string, args?: Record<string, unknown>): Promise<unknown> {
    const { data, error } = await admin.rpc(fn, args)
    if (error) throw new DbError(fn, error)
    return data
  }

  return {
    async getSettings(): Promise<Settings | null> {
      const { data, error } = await admin.from('quote_settings').select('writes_enabled,allowed_customer_ids').eq('id', 1).maybeSingle()
      if (error) throw new DbError('getSettings', error)
      const ids = data?.allowed_customer_ids
      // null means "everyone", so a missing value must not turn into null.
      if (!data || (ids !== null && !Array.isArray(ids))) return null
      return { writes_enabled: data.writes_enabled === true, allowed_customer_ids: ids }
    },

    async customerAgentId(customerId) {
      const { data, error } = await admin.from('customers').select('agent_id').eq('rivhit_id', customerId).limit(1)
      if (error) throw new DbError('customerAgentId', error)
      return Number(data?.[0]?.agent_id ?? 0) || 0
    },

    async getCorrection(id) {
      const { data, error } = await admin.from('quote_corrections').select(CORRECTION_COLS).eq('id', id).maybeSingle()
      if (error) throw new DbError('getCorrection', error)
      return (data as CorrectionRow | null) ?? null
    },

    async madeBy(number, order) {
      return ((await rpc('quotes_made_by', { p_number: number, p_order: order })) as { id: string; source_number: number | null } | null) ?? null
    },

    async replacedBy(number) {
      const { data, error } = await admin.from('quotes').select('replaced_by').eq('number', number).maybeSingle()
      if (error) throw new DbError('replacedBy', error)
      return (data?.replaced_by as number | null | undefined) ?? null
    },

    async claim(id, token, purpose) {
      return ((await rpc('quotes_claim', { p_id: id, p_token: token, p_for: purpose, p_by: opts.triggeredBy ?? null })) as CorrectionRow | null) ?? null
    },

    async engineUpdate(id, token, patch: EnginePatch, event, detail) {
      const by = opts.triggeredBy ? { triggered_by: opts.triggeredBy } : {}
      return (await rpc('quotes_engine_update', { p_id: id, p_token: token, p_patch: patch, p_event: event, p_detail: { ...by, ...detail } })) === true
    },

    async finishCorrection(a) {
      return (await rpc('quotes_finish_correction', {
        p_id: a.id, p_token: a.token, p_new_details: a.newDetails, p_new_hash: a.newHash,
        p_source_details: a.sourceDetails, p_source_hash: a.sourceHash, p_expected: a.expected, p_note: a.note,
        p_by: opts.triggeredBy ?? null,
      })) === true
    },

    async storeDetails(number, details, hash) {
      const r = (await rpc('quotes_store_details', { p_number: number, p_details: details, p_hash: hash })) as { dropped_marks?: unknown } | null
      return { dropped_marks: Array.isArray(r?.dropped_marks) ? r.dropped_marks : [] }
    },

    async upsertList(rows) {
      if (rows.length > 0) await rpc('quotes_upsert_list', { p_rows: rows })
    },

    async due() {
      const ids = ((await rpc('quotes_due')) as string[] | null) ?? []
      if (opts.envOff !== true || ids.length === 0) return ids
      // quotes_due knows writes_enabled but not the env switch. Without this, every
      // waiting correction would be claimed and released again every 2 minutes.
      const { data, error } = await admin.from('quote_corrections').select('id').eq('status', 'sending')
      if (error) throw new DbError('due', error)
      const sending = new Set(((data as { id: string }[] | null) ?? []).map((r) => r.id))
      return ids.filter((id) => sending.has(id))
    },

    async auditRows(sinceIso) {
      const { data, error } = await admin.from('quote_corrections').select('id,kind,source_number,new_number,expected')
        .eq('status', 'done').gte('finished_at', sinceIso)
        .order('audited_at', { ascending: true, nullsFirst: true }).order('finished_at', { ascending: true }).order('id').limit(AUDIT_ROWS)
      if (error) throw new DbError('auditRows', error)
      const rows = (data as Omit<AuditRow, 'new_replaced'>[] | null) ?? []
      if (rows.length === 0) return []
      const { data: old, error: e2 } = await admin.from('quotes').select('number')
        .in('number', rows.map((r) => r.new_number)).not('replaced_by', 'is', null)
      if (e2) throw new DbError('auditRows.replaced', e2)
      const replaced = new Set(((old as { number: number }[] | null) ?? []).map((q) => q.number))
      return rows.map((r) => ({ ...r, new_replaced: replaced.has(r.new_number) }))
    },

    async markAudited(id, atIso) {
      const ok = await rpc('quotes_engine_update', { p_id: id, p_token: null, p_patch: { audited_at: atIso }, p_event: null, p_detail: null })
      if (ok !== true) throw new DbError('markAudited', { message: 'the correction is not done' })
    },

    async raiseAlert(correctionId, quoteNumber, kind, message, detail) {
      await rpc('quotes_raise_alert', { p_correction_id: correctionId, p_quote_number: quoteNumber, p_kind: kind, p_message: message, p_detail: detail })
    },
  }
}

// ---------------------------------------------------------------------------
// Reads for index.ts
// ---------------------------------------------------------------------------

/** For the `status` action. A missing row shows as "off". */
export async function loadStatus(admin: Sb): Promise<{ writes_enabled: boolean; approval_required: boolean; allowed: 'all' | 'list' }> {
  const { data, error } = await admin.from('quote_settings').select('writes_enabled,approval_required,allowed_customer_ids').eq('id', 1).maybeSingle()
  if (error) throw new DbError('loadStatus', error)
  return {
    writes_enabled: data?.writes_enabled === true,
    approval_required: data?.approval_required !== false,
    allowed: data?.allowed_customer_ids === null ? 'all' : 'list',
  }
}

/** The stored Details with their age, or null when there are none. */
export async function loadCached(admin: Sb, number: number): Promise<{ details: RivhitDetails; at: string } | null> {
  const { data, error } = await admin.from('quotes').select('details,details_at').eq('number', number).maybeSingle()
  if (error) throw new DbError('loadCached', error)
  return data?.details && data.details_at ? { details: data.details, at: data.details_at } : null
}

/** When any quote was last written by a list sync. */
export async function lastListSync(admin: Sb): Promise<string | null> {
  const { data, error } = await admin.from('quotes').select('list_synced_at').not('list_synced_at', 'is', null)
    .order('list_synced_at', { ascending: false }).limit(1)
  if (error) throw new DbError('lastListSync', error)
  return data?.[0]?.list_synced_at ?? null
}

/** Counts one live Rivhit call for this person; false = over the limit. */
export async function takeLiveSlot(admin: Sb, uid: string): Promise<boolean> {
  const { data, error } = await admin.rpc('quotes_live_slot', { p_uid: uid })
  if (error) throw new DbError('quotes_live_slot', error)
  return data === true
}
