// documents — tax invoices and credit notes that a manager issues from the site (landing/app/admin/documents). D-052.
//
// Who may call it: a signed-in manager (documents_can in the database). pg_cron with the header x-inventory-cron opens run_due only.
//   open     a document as Rivhit has it now, for the screen and as the start of a new one: {type: 1 | 3 | 6, number}
//   issue    {id, kind, customer_id, lines, comments, total, source_number, base_hash, quote_number, sure}. The same id again is the same one.
//   again    look once more at one that stopped; close: the person looked in Rivhit and it is in order
//   copy     a link to Rivhit's own paper of a document
//
// Whether anything is written to Rivhit is decided by document_settings and env DOCUMENTS_RIVHIT_WRITES (anything but "on" stops it).
// Errors: {error: '<CODE>', message: '<Hebrew>'}. Logs: action, outcome, numbers of documents, timing. Never a token, a name, a sum or a text.

import { createClient } from 'jsr:@supabase/supabase-js@2'
import { type Deps, type RivhitDetails, type SendResult, BuildError, hashDetails, hundredths, isReversal, isSilent, normText, parseDocNumber, preflight } from '../quotes/engine.ts'
import { fetchRivhitToken, liveRivhit } from '../quotes/rivhit.ts'
import { DbError } from '../quotes/db.ts'
import { granted } from '../quotes/access.ts'
import { CREDIT, INVOICE, KINDS, type Kind, buildDocument, commentsOf, inWords, sendDocument, typeOf } from './engine.ts'
import { documentsDb } from './db.ts'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-region',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Max-Age': '7200',
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const QUOTE = 6
/** Stop starting new work after this; Supabase ends the request at 150 s. */
const BUDGET_MS = 100_000
/** So long somebody waits for the end of what he pressed. It goes on without him, and the screen asks how it is. */
const PATIENCE_MS = 15_000

const MESSAGES: Record<string, [number, string]> = {
  AUTH: [401, 'לא מחוברים למערכת'],
  METHOD: [405, 'בקשה לא תקינה'],
  INTERNAL: [500, 'שגיאה פנימית. נסו שוב.'],
  DOCUMENT_FORBIDDEN: [403, 'רק מנהל יכול להוציא חשבונית או זיכוי'],
  DOCUMENT_BAD_INPUT: [400, 'בקשה לא תקינה'],
  DOCUMENT_BAD: [400, 'אי אפשר להוציא את המסמך'],
  DOCUMENT_NOT_FOUND: [404, 'המסמך לא נמצא ברווחית'],
  DOCUMENT_NO_CUSTOMER: [404, 'הלקוח לא נמצא'],
  DOCUMENT_CHANGED: [409, 'החשבונית השתנתה ברווחית בינתיים. פתחו אותה שוב.'],
  DOCUMENT_CANCELLED: [409, 'החשבונית כבר בוטלה ברווחית'],
  DOCUMENT_CLOSED: [409, 'החשבונית סגורה ברווחית, כי שולמה. אפשר להוציא לה זיכוי.'],
  DOCUMENT_TWICE: [409, 'כבר תיקנו או ביטלו את החשבונית הזאת'],
  DOCUMENT_SIMILAR: [409, 'כבר יש מסמך כזה ללקוח הזה'],
  DOCUMENT_OFF: [409, 'ההוצאה מהאתר כבויה כרגע'],
  DOCUMENT_RIVHIT_ERROR: [502, 'רווחית לא ענתה. נסו שוב בעוד רגע.'],
}
class Refusal extends Error {
  code: string
  extra: Record<string, unknown>
  constructor(code: string, extra: Record<string, unknown> = {}) { super(code); this.code = code; this.extra = extra }
}
const refused = (code: string, extra: Record<string, unknown> = {}) => {
  const [status, message] = MESSAGES[code.split(':')[0]] ?? MESSAGES.INTERNAL
  return json({ error: code, message, ...extra }, status)
}
const bare = (code: string | null | undefined) => (code ? code.split(':')[0] : null)
const whole = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0 && v < 100_000_000
const on = (v: unknown) => v === true || v === 'true' || v === 1 || v === '1'
const switchedOff = () => { const v = (Deno.env.get('DOCUMENTS_RIVHIT_WRITES') ?? '').trim().toLowerCase(); return v !== '' && v !== 'on' }
/** Same time for every wrong guess of the same length. */
function sameSecret(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}
/** Only a link into Rivhit itself is handed on. */
function rivhitLink(v: unknown): string | null {
  try { const u = new URL(String(v ?? '')); return u.protocol === 'https:' && /(^|\.)rivhit\.co\.il$/.test(u.hostname) ? u.href : null } catch { return null }
}

/** What the screen needs of a document. The number of the customer's papers and the address stay here. */
async function forScreen(d: RivhitDetails, type: number, number: number) {
  const pf = type === INVOICE ? preflight(d) : null
  const x = d as unknown as Record<string, unknown>
  const other = !on(d.price_include_vat) ? 'המחירים במסמך הזה הם לפני מע״מ, ולכן אי אפשר להתחיל ממנו מכאן.' : Number(d.currency_id ?? 1) !== 1 ? 'המסמך הזה לא בשקלים, ולכן אי אפשר להתחיל ממנו מכאן.' : null
  return {
    other, type, number, customer_id: Number(d.customer_id), customer_name: normText(d.customer_name), date: x.document_date ?? null, comments: normText(d.comments), total: Math.abs(Number(d.document_total) || 0),
    cancelled: on(d.is_cancelled), closed: on(d.is_closed), reversal: type === QUOTE && isReversal(d), hash: await hashDetails(d),
    allocation: normText(x.confirmation_number).replace(/^0$/, '') || null, discount: Number(x.discount_amount) || 0, before_vat: Math.abs(Number(x.total_without_vat)) || null,
    fixable: pf ? { ok: pf.ok, reason: pf.reason ? inWords(pf.reason) : null } : null,
    lines: d.items.map((i) => ({
      item_id: Number(i.item_id), catalog_number: normText(i.catalog_number), description: normText(i.description), quantity: Number(i.quantity),
      price_nis: type === CREDIT ? -Number(i.price_nis) : Number(i.price_nis), bruto_price_nis: type === CREDIT ? -Number(i.bruto_price_nis) : Number(i.bruto_price_nis), storage_id: Number(i.storage_id ?? 1),
    })),
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return refused('METHOD')
  const started = Date.now()
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || typeof body !== 'object' || Array.isArray(body)) return refused('DOCUMENT_BAD_INPUT:body')
  const action = ['open', 'issue', 'again', 'close', 'copy', 'run_due'].includes(String(body.action)) ? String(body.action) : '?'
  const log = (fields: Record<string, unknown>) => console.log(JSON.stringify({ evt: 'documents', action, ...fields, ms: Date.now() - started }))

  try {
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } })
    const cronSecret = req.headers.get('x-inventory-cron')
    let uid: string | null = null
    if (cronSecret !== null) {
      const { data, error } = await admin.rpc('_get_inventory_cron_secret')
      if (error || typeof data !== 'string' || data.length < 32 || !sameSecret(data, cronSecret) || action !== 'run_due') throw new Refusal('DOCUMENT_FORBIDDEN')
    } else {
      const jwt = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '')
      if (!jwt) throw new Refusal('AUTH')
      const { data: who } = await admin.auth.getUser(jwt)
      uid = who?.user?.id ?? null
      if (!uid) throw new Refusal('AUTH')
      if (action === '?' || action === 'run_due' || !granted(await admin.rpc('documents_can', { p_uid: uid }))) throw new Refusal('DOCUMENT_FORBIDDEN')
    }
    const db = documentsDb(admin, uid)
    const token = await fetchRivhitToken(admin)
    if (!token) throw new Refusal('DOCUMENT_RIVHIT_ERROR', { message: 'חסר מפתח של רווחית בשרת' })
    const rivhitOf = (type: number, timeoutMs?: number) => liveRivhit({ token, docType: type, timeoutMs })

    /** Our own copy: of an invoice or a credit note (rivhit_copies), of a quote (quotes). */
    async function copyOf(type: number, number: number): Promise<{ details: RivhitDetails; at: string } | null> {
      const { data, error } = type === QUOTE ? await admin.from('quotes').select('details,at:details_at').eq('number', number).maybeSingle()
        : await admin.from('rivhit_copies').select('details,at').eq('doc_type', type).eq('doc_number', number).maybeSingle()
      if (error) throw new DbError('copyOf', error)
      const d = data?.details as RivhitDetails | null | undefined
      return d && data!.at && Array.isArray(d.items) && parseDocNumber(d.document_number) === number ? { details: d, at: String(data!.at) } : null
    }
    /**
     * As Rivhit has it now; when it does not answer, our copy (`stale`: of when). null = neither. What is made from a copy goes out only
     * after Rivhit was asked again: the engine compares the two before it writes anything.
     */
    async function read(type: number, number: number): Promise<{ d: RivhitDetails; stale: string | null } | null> {
      const copy = await copyOf(type, number)
      const r = await rivhitOf(type, copy ? 8_000 : undefined).documentDetails(number)
      if (r.kind === 'refused' && !r.sick) throw new Refusal('DOCUMENT_NOT_FOUND')
      if (r.kind === 'ok' && r.data && Array.isArray(r.data.items) && parseDocNumber(r.data.document_number) === number) {
        if (type !== QUOTE) { const { error } = await admin.rpc('rivhit_copy_keep', { p_type: type, p_number: number, p_details: r.data }); if (error) log({ outcome: 'no copy', code: error.code }) }
        return { d: r.data, stale: null }
      }
      return copy && { d: copy.details, stale: copy.at }
    }

    async function send(id: string, kind: Kind): Promise<SendResult> {
      const live = rivhitOf(typeOf(kind))
      const deps: Deps = {
        db, envOff: switchedOff(),
        rivhit: {
          ...live,
          // Rivhit adds up the lines itself. Another sum, or the other sign, means that it did not understand us: nothing is made.
          async documentCheck(b) {
            const r = await live.documentCheck(b)
            const said = r.kind === 'ok' ? hundredths((r.data as { amount?: unknown } | null)?.amount) : null
            const ours = b.items.reduce((s, i) => s + Math.round(i.quantity * i.price_nis * 100), 0)
            return said && Math.abs(said - ours) > b.items.length ? { kind: 'refused', code: 0, message: 'רווחית חישבה סכום אחר, ולכן לא הוצאנו כלום' } : r
          },
          async documentNew(p) {
            const r = await live.documentNew(p)
            const link = r.kind === 'ok' ? rivhitLink((r.data as { document_link?: unknown } | null)?.document_link) : null
            if (link) await db.keep(id, { link })
            return r
          },
          async documentCancel(number, comments, ref) {
            const r = await live.documentCancel(number, comments, ref)
            const x = r.kind === 'ok' ? (r.data as { cancel_document_number?: unknown; cancel_document_type?: unknown } | null) : null
            const made = Number(x?.cancel_document_type) === CREDIT ? parseDocNumber(x?.cancel_document_number) : null
            if (made) await db.keep(id, { cancel_number: made })
            return r
          },
        },
      }
      return await sendDocument(deps, id, kind)
    }
    /** The phone may close the page right after the tap. Let the run finish anyway. */
    async function sendAndTell(id: string, kind: Kind): Promise<Response> {
      const run = send(id, kind)
      const edge = (globalThis as { EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void } }).EdgeRuntime
      edge?.waitUntil?.(run.catch(() => {}))
      // While Rivhit is silent nobody waits for it: the row says where it is, and pg_cron goes on.
      let timer: ReturnType<typeof setTimeout> | undefined
      const r = await Promise.race([run, new Promise<null>((ok) => { timer = setTimeout(() => ok(null), PATIENCE_MS) })])
      clearTimeout(timer)
      const { data, error } = await admin.from('documents').select('id,kind,status,last_error,new_number,cancel_number,link,total_nis,source_number,customer_id,customer_name').eq('id', id).maybeSingle()
      if (error || !data) throw new DbError('after', error)
      log({ outcome: r ? r.stopped ?? data.status : 'goes on', kind, code: bare(data.last_error), new_number: data.new_number, cancel_number: data.cancel_number })
      const { total_nis, ...rest } = data
      return json({ ...rest, total: Math.abs(Number(total_nis)), last_error: data.last_error ? inWords(data.last_error) : null })
    }

    switch (action) {
      case 'open': {
        const { type, number } = body
        if (![INVOICE, CREDIT, QUOTE].includes(type as number) || !whole(number)) throw new Refusal('DOCUMENT_BAD_INPUT:number')
        const got = await read(type as number, number)
        if (!got) throw new Refusal('DOCUMENT_RIVHIT_ERROR')
        log({ outcome: got.stale ? 'copy' : 'ok', type, number })
        return json({ ...(await forScreen(got.d, type as number, number)), stale: got.stale })
      }

      case 'copy': {
        const { type, number } = body
        if (![INVOICE, CREDIT, QUOTE].includes(type as number) || !whole(number)) throw new Refusal('DOCUMENT_BAD_INPUT:number')
        const r = await rivhitOf(type as number).documentCopy(number)
        const link = r.kind === 'ok' ? rivhitLink(r.data?.document_link) : null
        if (!link) throw new Refusal(r.kind === 'refused' && !r.sick ? 'DOCUMENT_NOT_FOUND' : 'DOCUMENT_RIVHIT_ERROR')
        log({ outcome: 'ok', type, number })
        return json({ link })
      }

      case 'issue': {
        const { id, kind, customer_id, lines, total, source_number: source, base_hash, quote_number: quote, sure } = body
        if (typeof id !== 'string' || !UUID.test(id)) throw new Refusal('DOCUMENT_BAD_INPUT:id')
        if (!KINDS.includes(kind as Kind)) throw new Refusal('DOCUMENT_BAD_INPUT:kind')
        const k = kind as Kind
        if (!whole(customer_id)) throw new Refusal('DOCUMENT_BAD_INPUT:customer_id')
        if (source !== null && source !== undefined && !whole(source)) throw new Refusal('DOCUMENT_BAD_INPUT:source_number')
        if (quote !== null && quote !== undefined && !whole(quote)) throw new Refusal('DOCUMENT_BAD_INPUT:quote_number')
        // Pressed before? Then nothing is asked again, and it goes on from where it is.
        const { data: was, error } = await admin.from('documents').select('kind').eq('id', id).maybeSingle()
        if (error) throw new DbError('was', error)
        if (was) return await sendAndTell(id, was.kind as Kind)

        const settings = await db.getSettings()
        if (switchedOff() || !settings?.writes_enabled) throw new Refusal('DOCUMENT_OFF')
        let snapshot: RivhitDetails | null = null
        if (k === 'fix' || k === 'cancel') {
          if (!whole(source)) throw new Refusal('DOCUMENT_BAD_INPUT:source_number')
          snapshot = (await read(INVOICE, source))?.d ?? null
          if (!snapshot) throw new Refusal('DOCUMENT_RIVHIT_ERROR')
          if (on(snapshot.is_cancelled)) throw new Refusal('DOCUMENT_CANCELLED')
          if (on(snapshot.is_closed)) throw new Refusal('DOCUMENT_CLOSED')
          if (Number(snapshot.customer_id) !== customer_id || (await hashDetails(snapshot)) !== base_hash) throw new Refusal('DOCUMENT_CHANGED')
          const pf = k === 'fix' ? preflight(snapshot) : null
          if (pf && !pf.ok) throw new Refusal('DOCUMENT_BAD', { message: inWords(pf.reason ?? '') })
        }
        const comments = commentsOf(k, body.comments, (source as number | undefined) ?? null)
        let sum = Number(snapshot?.document_total ?? 0)
        if (k !== 'cancel') {
          sum = buildDocument(k, { customer_id, comments, lines }, k === 'fix' ? snapshot : null, 'KT-AAAAAAAA', 0, '').expected.document_total
          // What he saw is what goes out.
          if (hundredths(total) !== hundredths(Math.abs(sum))) throw new Refusal('DOCUMENT_BAD', { message: 'הסכום השתנה. בדקו אותו שוב.' })
        }
        await db.add({
          id, kind: k, customer_id, source_number: source ?? null, quote_number: quote ?? null, lines: k === 'cancel' ? [] : lines, total_nis: k === 'cancel' ? -sum : sum, comments,
          base_snapshot: snapshot, base_hash: snapshot ? base_hash : null,
        }, uid!, sure === true)
        return await sendAndTell(id, k)
      }

      case 'again':
      case 'close': {
        if (typeof body.id !== 'string' || !UUID.test(body.id)) throw new Refusal('DOCUMENT_BAD_INPUT:id')
        const row = await db.byHand(body.id, action, uid!)
        if (action === 'again') return await sendAndTell(row.id, row.doc_kind)
        log({ outcome: row.status })
        return json({ id: row.id, status: row.status })
      }

      case 'run_due': {
        const all = await db.dueNow()
        const done: unknown[] = []
        // Rivhit is silent: then nothing is touched, and nothing loses a turn.
        if (all.length > 0 && !switchedOff() && (await isSilent({ rivhit: rivhitOf(INVOICE), now: () => new Date() }).catch(() => false))) {
          log({ outcome: 'down', left: all.length })
          return json({ done: 0, left: all.length })
        }
        for (const x of all) {
          if (Date.now() - started > BUDGET_MS) break
          const r = await send(x.id, x.kind)
          done.push({ status: r.stopped ?? r.status, code: bare(r.error), new_number: r.new_number })
          if (r.down) break
        }
        log({ outcome: 'ok', left: all.length - done.length, results: done })
        return json({ done: done.length, left: all.length - done.length })
      }
    }
    throw new Refusal('DOCUMENT_BAD_INPUT:action')
  } catch (e) {
    if (e instanceof Refusal) { log({ outcome: bare(e.code) }); return refused(e.code, e.extra) }
    if (e instanceof BuildError) { log({ outcome: 'DOCUMENT_BAD' }); return refused('DOCUMENT_BAD', { message: inWords(e.reason) }) }
    // What the database refused by name.
    const named = e instanceof DbError ? e.message.match(/DOCUMENT_[A-Z_]+(?::\d+)?/)?.[0] : null
    if (named && MESSAGES[named.split(':')[0]]) { log({ outcome: bare(named) }); return refused(named) }
    log({ outcome: 'exception', kind: (e as Error)?.name ?? 'Error', ...(e instanceof DbError ? { where: e.where, code: e.code } : {}) })
    return refused('INTERNAL')
  }
})
