// documents/db.ts — the `Db` of the sending engine, over the table `documents` (supabase/2026-12-documents.sql).
//
// Runs with the SERVICE ROLE client, which may only read the table: every change goes through an SQL function that checks the claim.
// Every database error throws. What the engine asks about quotes only (picking marks, the list, the nightly check) is not here.

import { DbError } from '../quotes/db.ts'
import type { CorrectionRow, Db, EnginePatch, Settings } from '../quotes/engine.ts'
import type { DocRow, Kind } from './engine.ts'

// deno-lint-ignore no-explicit-any
type Sb = any

/** Two more fields than a quote has: Rivhit's own credit note, and the link to the original. */
export type DocPatch = EnginePatch & { cancel_number?: number; link?: string }

export interface DocumentsDb extends Db {
  add(row: Record<string, unknown>, by: string, sure: boolean): Promise<DocRow>
  byHand(id: string, what: 'again' | 'close', by: string): Promise<DocRow>
  dueNow(): Promise<{ id: string; kind: Kind }[]>
  /** Something Rivhit said that is told only once. A miss is not worth a stop. */
  keep(id: string, patch: DocPatch): Promise<void>
}

export function documentsDb(admin: Sb, triggeredBy: string | null): DocumentsDb {
  const tokens = new Map<string, string>()
  async function rpc(fn: string, args?: Record<string, unknown>): Promise<unknown> {
    const { data, error } = await admin.rpc(fn, args)
    if (error) throw new DbError(fn, error)
    return data
  }
  const notHere = () => Promise.reject(new Error('not a quote'))
  const update = async (id: string, token: string, patch: DocPatch, event: string | null, detail: Record<string, unknown>) =>
    (await rpc('documents_engine_update', { p_id: id, p_token: token, p_patch: patch, p_event: event, p_detail: detail })) === true

  return {
    async getSettings(): Promise<Settings | null> {
      const { data, error } = await admin.from('document_settings').select('writes_enabled,allowed_customer_ids').maybeSingle()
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
    getCorrection: notHere,
    /** The invoice that somebody corrects now is itself the new one of a correction that did not end: its old one may be open too. */
    async madeBy(number) {
      const { data, error } = await admin.from('documents').select('id,source_number').eq('new_number', number).eq('kind', 'fix').not('status', 'in', '("done","failed")').limit(1)
      if (error) throw new DbError('madeBy', error)
      return (data?.[0] as { id: string; source_number: number | null } | undefined) ?? null
    },
    replacedBy: () => Promise.resolve(null),
    async claim(id, token) {
      const row = ((await rpc('documents_claim', { p_id: id, p_token: token, p_by: triggeredBy })) as CorrectionRow | null) ?? null
      if (row) tokens.set(id, token)
      return row
    },
    engineUpdate: update,
    async keep(id, patch) {
      try { await update(id, tokens.get(id) ?? '', patch, null, {}) } catch { /* the document itself is what counts */ }
    },
    async finishCorrection(a) {
      return (await rpc('documents_finish', { p_id: a.id, p_token: a.token, p_by: triggeredBy })) === true
    },
    storeDetails: () => Promise.resolve({ dropped_marks: [] }),
    upsertList: notHere,
    async due() { return (await this.dueNow()).map((x) => x.id) },
    async dueNow() { return ((await rpc('documents_due')) as { id: string; kind: Kind }[] | null) ?? [] },
    auditRows: notHere,
    markAudited: notHere,
    // What the new invoice does not have although the old one had it. The manager typed the new one himself, so it is only written down.
    async raiseAlert(id, number, kind, message, detail) {
      await update(id, tokens.get(id) ?? '', {}, `alert_${kind}`, { number, message, count: detail.count ?? null })
    },
    async add(row, by, sure) { return (await rpc('documents_add', { p: row, p_by: by, p_sure: sure })) as DocRow },
    async byHand(id, what, by) { return (await rpc('documents_by_hand', { p_id: id, p_what: what, p_by: by })) as DocRow },
  }
}
