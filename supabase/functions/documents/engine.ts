// documents/engine.ts — tax invoices and credit notes that a manager issues from the site, in Rivhit, with Rivhit's own numbers.
//
// The sending is the one of the price quotes (../quotes/engine.ts): the proof on disk before the call, one document for one press,
// never a second one after a lost answer, and everything is read back and compared. Here is only what is different:
//   invoice  a new tax invoice                        New (type 1)
//   credit   a credit note for a part, or without one New (type 3): the prices go with a minus, as Rivhit keeps them
//   fix      an invoice that went out with a mistake  New (type 1), read back, then Cancel of the old one: Rivhit makes the credit note
//   cancel   an invoice that should not have been     Cancel alone
// An invoice that went out is never changed. That is the law, and Rivhit cannot do it either.
//
// No Deno APIs and no imports from outside: landing/tests/documents.test.mjs runs it in node.

import {
  type CorrectionRow, type Deps, type ExpectedDoc, type ExpectedLine, type NewDocBody, type NewDocItem, type Paper, type RivhitDetails, type SendResult,
  BuildError, CANCEL_SETTLE_MS, MAX_ATTEMPTS, MAX_COMMENTS, REVERSAL_PREFIX,
  cancelPending, hundredths, isSilent, israelDate, lineTotalAgorot, maySend, normName, normText, ownContact, readDoc, refuse, sendCorrection, sourceProblem, splitName,
} from '../quotes/engine.ts'

export const INVOICE = 1
export const CREDIT = 3
/** What the office gives every invoice and credit note (checked on the 66 invoices of 12.2026). */
export const SORT_CODE = 100
const MAX_LINES = 400
const MAX_TEXT = 200

export type Kind = 'invoice' | 'credit' | 'fix' | 'cancel'
export const KINDS: Kind[] = ['invoice', 'credit', 'fix', 'cancel']
export const typeOf = (kind: Kind) => (kind === 'credit' ? CREDIT : INVOICE)

/** A line as the manager sees it: the sum of a credit note is written without a minus. */
export interface DocLine {
  item_id: number
  catalog_number?: string | null
  description?: string | null
  quantity: number
  price_nis: number
  bruto_price_nis?: number | null
  storage_id?: number | null
}
/** The columns of `documents` that the sending needs. `kind` is the word of the quotes engine, `doc_kind` ours. */
export interface DocRow extends CorrectionRow { doc_kind: Kind }

/** The reasons of the quotes engine, in the words of an invoice. */
export const inWords = (s: string) => s.replace(/הצעת מחיר/g, 'חשבונית מס').replace(/הצעה/g, 'חשבונית')

const EMOJI = /\p{Extended_Pictographic}/u

/** What stands on a credit note about one invoice, so that whoever reads it knows which one. */
export function commentsOf(kind: Kind, comments: unknown, source: number | null): string {
  const own = normText(comments)
  const about = kind === 'credit' && source ? `זיכוי בגין חשבונית מס ${source}` : ''
  return about && !own.includes(String(source)) ? [about, own].filter(Boolean).join('\n') : own
}

export function buildDocument(kind: Kind, c: Pick<CorrectionRow, 'customer_id' | 'comments'> & { lines: unknown }, snapshot: RivhitDetails | null, marker: string, agentId: number, today: string): { payload: NewDocBody; expected: ExpectedDoc } {
  if ((kind === 'fix') !== !!snapshot) refuse('חסר העתק של החשבונית המקורית')
  if (snapshot && Number(snapshot.customer_id) !== Number(c.customer_id)) throw new BuildError('CUSTOMER_MISMATCH', 'הלקוח שונה מהלקוח בחשבונית המקורית')
  const sign = kind === 'credit' ? -1 : 1
  const from = (Array.isArray(c.lines) ? c.lines : []) as DocLine[]
  if (from.length === 0) refuse('אין שורות במסמך')
  if (from.length > MAX_LINES) refuse(`יותר מדי שורות (עד ${MAX_LINES})`)
  const items: NewDocItem[] = []
  const lines: ExpectedLine[] = []
  let total = 0
  for (const l of from) {
    const item = Number(l.item_id)
    const text = normText(l.description)
    const q = hundredths(l.quantity)
    const p = hundredths(l.price_nis)
    const b = l.bruto_price_nis === null || l.bruto_price_nis === undefined ? p : hundredths(l.bruto_price_nis)
    if (!Number.isSafeInteger(item) || item < 0) refuse('יש שורה עם פריט לא תקין')
    if (!text) refuse('יש שורה בלי תיאור')
    if (text.length > MAX_TEXT) refuse(`התיאור "${text.slice(0, 30)}…" ארוך מדי`)
    if (EMOJI.test(text) && item === 0) refuse('אי אפשר לשים סמיילי במסמך')
    if (q === null || q <= 0) refuse(`חסרה כמות: ${text}`)
    if (p === null || b === null) refuse(`חסר מחיר: ${text}`)
    // A discount written as a line of its own is the only thing with a minus.
    if (p! < 0 && item !== 0) refuse(`המחיר לא יכול להיות במינוס: ${text}`)
    const t = lineTotalAgorot(q!, sign * p!)
    total += t
    if (!Number.isSafeInteger(t) || !Number.isSafeInteger(total)) refuse('הסכום גדול מדי')
    const line = {
      item_id: item, quantity: q! / 100, price_nis: (sign * p!) / 100, bruto_price_nis: (sign * b!) / 100, description: text, storage_id: Number(l.storage_id ?? 1) || 1,
    }
    items.push({ ...line, catalog_number: normText(l.catalog_number) })
    lines.push({ ...line, total_line: t / 100 })
  }
  if (sign * total <= 0) refuse('הסכום חייב להיות יותר מאפס')

  const comments = normText(c.comments)
  if (comments.length > MAX_COMMENTS) refuse(`ההערות ארוכות מדי (עד ${MAX_COMMENTS} תווים)`)
  if (EMOJI.test(comments)) refuse('אי אפשר לשים סמיילי במסמך')
  // So starts the comment that Rivhit writes by itself on what it cancels.
  if (comments.startsWith(REVERSAL_PREFIX) || comments.startsWith('ביטול חשבונית')) refuse('ההערות לא יכולות להתחיל במילים "ביטול חשבונית"')
  const name = normName(snapshot?.customer_name)
  if (snapshot && !name) refuse('חסר שם הלקוח בחשבונית')
  const head = {
    customer_id: Number(c.customer_id),
    agent_id: Number(snapshot ? snapshot.agent_id ?? 0 : agentId),
    sort_code: Number(snapshot ? snapshot.sort_code ?? SORT_CODE : SORT_CODE),
    price_include_vat: true, comments, order: marker,
  }
  return {
    payload: {
      document_type: typeOf(kind), ...head,
      ...(snapshot ? { ...splitName(snapshot.customer_name), ...ownContact(snapshot) } : {}),
      items, due_date: today,
      // The stock moves as when the office makes the document in Rivhit: 548 of 579 counted products fit to the unit (31.12.2026).
      no_update_inventory: false,
      send_mail: false, create_customer: false, create_items: false, prevent_duplicates: true,
    },
    expected: { ...head, ...(snapshot ? { customer_name: name } : {}), lines, document_total: total / 100 },
  }
}

export function paperOf(kind: Kind, today: () => string = () => israelDate(new Date())): Paper {
  return {
    type: typeOf(kind),
    build: (c, snapshot, marker, agentId) => buildDocument(kind, c, snapshot, marker, agentId, today()),
    cancelNote: (n) => `הוחלפה בחשבונית מס ${n}`,
  }
}

/**
 * Cancels an invoice. Rivhit answers with a credit note of its own. A second Cancel would make a second one, so after an unclear
 * answer the invoice is read again, not before two minutes passed, and only then may one more be sent.
 */
export async function cancelInvoice(deps: Deps, id: string): Promise<SendResult> {
  const { db, rivhit } = deps
  const now = () => (deps.now ? deps.now() : new Date())
  const uuid = () => (deps.uuid ? deps.uuid() : crypto.randomUUID())
  const token = uuid()
  const c = await db.claim(id, token, 'send')
  if (!c) return { id, status: null, error: null, new_number: null, stopped: 'not_claimed' }
  const source = c.source_number!
  const lost = (): SendResult => ({ id, status: null, error: null, new_number: null, stopped: 'claim_lost' })
  const stop = async (status: 'approved' | 'created' | 'failed' | 'needs_attention', error: string, extra: { attempts?: number } = {}): Promise<SendResult> =>
    (await db.engineUpdate(id, token, { status, last_error: error, ...extra, claim_token: null }, 'cancel_stopped', { code: error })) ? { id, status, error, new_number: null } : lost()
  const waiting = c.cancel_started_at ? 'created' : 'approved'
  const miss = async (error: string, sent = !!c.cancel_started_at): Promise<SendResult> => {
    if (await isSilent(deps)) return { ...(await stop(sent ? 'created' : 'approved', error)), down: true }
    const attempts = (Number(c.attempts) || 0) + 1
    return stop(attempts >= MAX_ATTEMPTS ? (sent ? 'needs_attention' : 'failed') : sent ? 'created' : 'approved', error, { attempts })
  }
  const finish = async (d: RivhitDetails, hash: string): Promise<SendResult> =>
    (await db.finishCorrection({ id, token, newDetails: d, newHash: hash, sourceDetails: d, sourceHash: hash, expected: null, note: null })) ? { id, status: 'done', error: null, new_number: null } : lost()

  if (!(await maySend(deps, c.customer_id, c))) return await stop(waiting, 'SENDING_OFF')
  const lookedAt = now().getTime()
  const src = await readDoc(deps, source)
  if (!src) return await miss('RIVHIT_UNREACHABLE')
  if (src.cancelled) return c.cancel_started_at ? await finish(src.details, src.hash) : await stop('failed', 'SOURCE_CANCELLED')
  if (cancelPending(c, lookedAt)) return await stop('created', 'CANCEL_WAIT')
  const problem = sourceProblem(c, src)
  if (problem) return await stop(c.cancel_started_at ? 'needs_attention' : 'failed', problem)
  if (!(await maySend(deps, src.details.customer_id, c))) return await stop(waiting, 'SENDING_OFF')

  const ref = c.cancel_ref ?? uuid()
  if (!(await db.engineUpdate(id, token, { cancel_ref: ref, cancel_started_at: now().toISOString() }, 'cancel_started', { source_number: source }))) return lost()
  const r = await rivhit.documentCancel(source, normText(c.comments) || 'טעות', ref)
  const after = await readDoc(deps, source)
  if (after?.cancelled) return await finish(after.details, after.hash)
  if (after && r.kind === 'refused') return await stop('failed', `CANCEL_REFUSED:${r.message}`)
  return await miss(after ? 'CANCEL_FAILED' : 'RIVHIT_UNREACHABLE', true)
}
export { CANCEL_SETTLE_MS }

export const sendDocument = (deps: Deps, id: string, kind: Kind): Promise<SendResult> =>
  kind === 'cancel' ? cancelInvoice(deps, id) : sendCorrection({ ...deps, paper: deps.paper ?? paperOf(kind) }, id)
