// quotes — reads Rivhit's price quotes (הצעות מחיר) for the workers' screen and
// sends approved corrections. Spec: docs/quotes/CONTRACT.md. Runbook: ./README.md.
//
// Who may call it:
//   people    a signed-in user. The JWT proves who; quote_can_for() in the
//             database decides what (access.ts maps each action to a permission).
//               status, details, refresh_list   view
//               send, resolve                   approve
//   pg_cron   header x-inventory-cron with the secret that lives only in the
//             database. It opens sync_list, run_due and audit, and nothing else.
//
// Whether anything is written to Rivhit is decided in engine.ts (S1), from the
// database and env QUOTES_RIVHIT_WRITES. The client has no say in it.
//
// Errors: {error: '<CODE>', message: '<Hebrew>'} with a 4xx/5xx status.
// Logs: one JSON line per request — action, outcome, counts, timing. Never a
// token, JWT, secret, customer name, document or error text (S8).

import { createClient } from 'jsr:@supabase/supabase-js@2'
import {
  type Deps, type ResolveOutcome, type Rivhit, type SendResult,
  audit, fetchDetails, preflight, resolveCorrection, runDue, sendCorrection, syncList,
} from './engine.ts'
import { fetchRivhitToken, liveRivhit } from './rivhit.ts'
import { DbError, lastListSync, loadCached, loadStatus, supabaseDb, takeLiveSlot } from './db.ts'
import { cronMayRun, granted, requiredPermission } from './access.ts'

const cors = {
  'Access-Control-Allow-Origin': '*',
  // x-region: the page asks for the region of the database (components/api.ts). Without it here the browser blocks every call.
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-region',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  // Otherwise the browser asks "may I?" again before each call, and that is one more trip.
  'Access-Control-Max-Age': '7200',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_INT = 2_147_483_647
/** A cached copy younger than this is as good as a live read. */
const DETAILS_FRESH_MS = 15_000
const LIST_FRESH_MS = 30_000
/** Stop starting new work after this; Supabase ends the request at 150 s. */
const BUDGET_MS = 110_000
/** So long somebody waits for the end of what he sent. The run goes on without him. */
const PATIENCE_MS = 15_000
/**
 * The nightly list sync, the sender and the stock count use the same 200 calls
 * a minute, so the audit takes about 130 of them.
 */
const AUDIT_INTERVAL_MS = 450

const MESSAGES: Record<string, [number, string]> = {
  AUTH: [401, 'לא מחוברים למערכת'],
  METHOD: [405, 'בקשה לא תקינה'],
  INTERNAL: [500, 'שגיאה פנימית. נסו שוב.'],
  QUOTE_FORBIDDEN: [403, 'אין לך הרשאה לפעולה הזאת'],
  QUOTE_NOT_FOUND: [404, 'לא נמצא'],
  QUOTE_BAD_INPUT: [400, 'בקשה לא תקינה'],
  QUOTE_BAD_STATUS: [409, 'אי אפשר לעשות את זה במצב הנוכחי'],
  QUOTE_CONFLICT: [409, 'מישהו עדכן את זה בינתיים. רעננו ובדקו שוב.'],
  QUOTE_SENDING: [409, 'התיקון נשלח עכשיו לרווחית. נסו שוב בעוד רגע.'],
  QUOTE_RESOLVE_MISMATCH: [409, 'המצב ברווחית לא מתאים לבחירה הזאת'],
  QUOTE_TOO_MANY_CALLS: [429, 'יותר מדי בקשות. חכו דקה ונסו שוב.'],
  QUOTE_RIVHIT_ERROR: [502, 'רווחית לא ענתה. נסו שוב בעוד רגע.'],
}

/** An answer that is not a success. Thrown from anywhere, turned into a Response in one place. */
class Refusal extends Error {
  code: string
  extra: Record<string, unknown>
  constructor(code: string, extra: Record<string, unknown> = {}) {
    super(code)
    this.name = 'Refusal'
    this.code = code
    this.extra = extra
  }
}
function errorResponse(code: string, extra: Record<string, unknown> = {}) {
  const [status, message] = MESSAGES[code.split(':')[0]] ?? MESSAGES.INTERNAL
  return json({ error: code, message, ...extra }, status)
}

const age = (iso: string | null) => (iso ? Math.abs(Date.now() - Date.parse(iso)) : Infinity)

/**
 * The server-side switch. Anything written in it except "on" stops the sending,
 * so a typo made in an emergency cannot leave it running.
 */
function sendingSwitchedOff(): boolean {
  const v = (Deno.env.get('QUOTES_RIVHIT_WRITES') ?? '').trim().toLowerCase()
  return v !== '' && v !== 'on'
}

/** Same time for every wrong guess of the same length. */
function sameSecret(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

/** What a send left behind. `last_error` and not `error`: the request itself did not fail. */
const sendAnswer = (r: SendResult) => ({
  id: r.id, status: r.status, last_error: r.error, new_number: r.new_number, ...(r.stopped ? { stopped: r.stopped } : {}),
})
/** Engine codes may carry Rivhit's text after the colon; the log gets the code only. */
const bare = (code: string | null | undefined) => (code ? code.split(':')[0] : null)

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return errorResponse('METHOD')
  const started = Date.now()
  const deadline = started + BUDGET_MS

  const parsed: unknown = await req.json().catch(() => null)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return errorResponse('QUOTE_BAD_INPUT:body')
  const body = parsed as Record<string, unknown>
  const action = typeof body.action === 'string' ? body.action : ''

  const cronSecret = req.headers.get('x-inventory-cron')
  const log = (fields: Record<string, unknown>) => console.log(JSON.stringify({
    evt: 'quotes', by: cronSecret === null ? 'user' : 'cron',
    // Unknown text from outside is not copied into the log.
    action: requiredPermission(action) || cronMayRun(action) ? action : '?', ...fields, ms: Date.now() - started,
  }))

  try {
    const url = Deno.env.get('SUPABASE_URL')!
    const auth = { persistSession: false, autoRefreshToken: false }
    const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth })

    // ---- who is calling, and may they
    const jwt = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '')
    let uid: string | null = null
    if (cronSecret !== null) {
      const { data, error } = await admin.rpc('_get_inventory_cron_secret')
      const ok = !error && typeof data === 'string' && data.length >= 32 && sameSecret(data, cronSecret)
      if (!ok || !cronMayRun(action)) throw new Refusal('QUOTE_FORBIDDEN')
    } else {
      if (!jwt) throw new Refusal('AUTH')
      const { data: who } = await admin.auth.getUser(jwt)
      uid = who?.user?.id ?? null
      if (!uid) throw new Refusal('AUTH')
      const permission = requiredPermission(action)
      if (!permission || !granted(await admin.rpc('quote_can_for', { p_uid: uid, p_action: permission }))) throw new Refusal('QUOTE_FORBIDDEN')
    }

    const envOff = sendingSwitchedOff()
    const db = supabaseDb(admin, { triggeredBy: uid, envOff })
    /** Asked for only when Rivhit is really needed. Without a token nothing is started. */
    async function deps(minIntervalMs?: number, timeoutMs?: number): Promise<Deps> {
      const token = await fetchRivhitToken(admin)
      if (!token) throw new Refusal('QUOTE_RIVHIT_ERROR', { message: 'חסר מפתח של רווחית בשרת' })
      const rivhit: Rivhit = liveRivhit({ token, minIntervalMs, timeoutMs })
      return { db, rivhit, envOff }
    }

    switch (action) {
      // -------------------------------------------------------------- people
      case 'status': {
        const s = await loadStatus(admin)
        log({ outcome: 'ok' })
        return json({ ...s, env_off: envOff })
      }

      case 'details': {
        const number = body.number
        if (typeof number !== 'number' || !Number.isInteger(number) || number < 1 || number > MAX_INT) throw new Refusal('QUOTE_BAD_INPUT:number')
        const cached = await loadCached(admin, number)
        const fresh = cached !== null && age(cached.at) < DETAILS_FRESH_MS
        let details = cached?.details ?? null
        let dropped: unknown[] = []
        let stale = false
        if (!fresh) {
          if (!(await takeLiveSlot(admin, uid!))) throw new Refusal('QUOTE_TOO_MANY_CALLS')
          // With a copy at hand nobody waits long for a Rivhit that does not answer.
          const r = await fetchDetails(await deps(undefined, cached ? 8_000 : undefined), number)
          if (r.ok) { details = r.details; dropped = r.dropped_marks }
          // Our copy is good enough to read, to print and to begin a correction: before anything is sent, it is compared with Rivhit.
          else if (r.error === 'QUOTE_RIVHIT_ERROR' && cached) stale = true
          else throw new Refusal(r.error)
        }
        // quote_get checks auth.uid() itself, so it is asked as the user.
        const asUser = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, { auth, global: { headers: { Authorization: `Bearer ${jwt}` } } })
        const { data: quote, error } = await asUser.rpc('quote_get', { p_number: number })
        if (error || !quote) {
          const code = String(error?.message ?? '').match(/^QUOTE_(FORBIDDEN|NOT_FOUND)$/)?.[0]
          throw code ? new Refusal(code) : new DbError('quote_get', error)
        }
        log({ outcome: 'ok', quote: number, live: !fresh && !stale, stale, dropped: dropped.length })
        return json({ quote, correctable: preflight(details), dropped_marks: dropped, ...(stale ? { stale } : {}) })
      }

      case 'refresh_list': {
        if (age(await lastListSync(admin)) < LIST_FRESH_MS) {
          log({ outcome: 'fresh' })
          return json({ ok: true, refreshed: false })
        }
        // While Rivhit is down the time above does not move, so repeated taps are limited per person too.
        if (!(await takeLiveSlot(admin, uid!))) throw new Refusal('QUOTE_TOO_MANY_CALLS')
        const r = await syncList(await deps(), { deadline })
        if (!r.ok) throw new Refusal('QUOTE_RIVHIT_ERROR')
        log({ outcome: 'ok', rows: r.rows })
        return json({ ok: true, refreshed: true })
      }

      case 'send': {
        const id = body.correction_id
        if (typeof id !== 'string' || !UUID.test(id)) throw new Refusal('QUOTE_BAD_INPUT:correction_id')
        const run = sendCorrection(await deps(), id)
        // The phone may close the page right after the tap. Let the run finish anyway.
        const edge = (globalThis as { EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void } }).EdgeRuntime
        edge?.waitUntil?.(run.catch(() => {}))
        // While Rivhit is silent nobody waits for it: it goes on without him, and the screen says so.
        let timer: ReturnType<typeof setTimeout> | undefined
        const first = await Promise.race([run, new Promise<null>((ok) => { timer = setTimeout(() => ok(null), PATIENCE_MS) })])
        clearTimeout(timer)
        let r = first ?? { id, status: 'sending', error: null, new_number: null } as Awaited<typeof run>
        if (!first || r.stopped === 'not_claimed') {
          // Nothing was ours to send: say what the row looks like now.
          const c = await db.getCorrection(id)
          if (!c) throw new Refusal('QUOTE_NOT_FOUND')
          if (['draft', 'submitted', 'rejected', 'cancelled'].includes(c.status)) throw new Refusal(`QUOTE_BAD_STATUS:${c.status}`)
          r = { ...r, status: c.status, error: c.last_error, new_number: c.new_number }
        }
        log({ outcome: r.stopped ?? r.status, correction: id, code: bare(r.error), new_number: r.new_number })
        return json(sendAnswer(r))
      }

      case 'resolve': {
        const { correction_id: id, outcome, note, expected_version: version } = body
        if (typeof id !== 'string' || !UUID.test(id)) throw new Refusal('QUOTE_BAD_INPUT:correction_id')
        if (typeof outcome !== 'string') throw new Refusal('QUOTE_BAD_INPUT:outcome')
        if (typeof note !== 'string') throw new Refusal('QUOTE_BAD_INPUT:note')
        if (typeof version !== 'number' || !Number.isInteger(version)) throw new Refusal('QUOTE_BAD_INPUT:version')
        const r = await resolveCorrection(await deps(), {
          // The engine checks `outcome` against the kind of the correction.
          id, outcome: outcome as ResolveOutcome, note, expectedVersion: version, actor: { id: uid!, name: null }, searched: body.searched === true,
        })
        if (!r.ok) {
          const { ok: _ok, error, ...extra } = r
          throw new Refusal(error, extra)
        }
        log({ outcome: r.status, correction: id, choice: outcome })
        return json({ id: r.id, status: r.status, new_number: r.new_number })
      }

      // ---------------------------------------------------------------- cron
      case 'sync_list': {
        const r = await syncList(await deps(), { full: body.full === true, deadline })
        log({ outcome: r.ok ? 'ok' : 'partial', full: body.full === true, windows: r.windows, failed: r.failed, rows: r.rows })
        return json(r)
      }

      case 'run_due': {
        const { results, left } = await runDue(await deps(), { deadline })
        log({ outcome: 'ok', left, results: results.map((r) => ({ id: r.id, status: r.stopped ?? r.status, code: bare(r.error), new_number: r.new_number })) })
        return json({ results: results.map(sendAnswer), left })
      }

      case 'audit': {
        const r = await audit(await deps(AUDIT_INTERVAL_MS), { deadline })
        log({ outcome: 'ok', ...r })
        return json(r)
      }
    }
    throw new Refusal('QUOTE_FORBIDDEN')
  } catch (e) {
    if (e instanceof Refusal) {
      log({ outcome: bare(e.code) })
      return errorResponse(e.code, e.extra)
    }
    // DB and HTTP messages may hold values, so only names and codes are logged.
    log({ outcome: 'exception', kind: (e as Error)?.name ?? 'Error', ...(e instanceof DbError ? { where: e.where, code: e.code } : {}) })
    return errorResponse('INTERNAL')
  }
})
