// rivhit-push/engine.ts — sends one stored order to Rivhit as a price quote (type 6).
//
// The way to do harm is a second document for the same order. Rivhit can make a
// document and still answer with an error (a 504 at its gateway), so:
//   R1  Before a document leaves, the time is saved. From then on "we do not know"
//       is true until a search says otherwise, also after a crash.
//   R2  An order that may be there already is looked for first, by the mark it
//       carries in the field "order". Found: that is its document. No answer to the
//       search: it waits. Never sent again on a guess.
//   R3  "Not found" counts only SETTLE_MS after the last document left: a slow one
//       may still arrive.
//   R4  The same request_reference every time, with prevent_duplicates, so Rivhit
//       refuses a double by itself too (-107). A new one only after a clear refusal.
//   R5  Only an answer that Rivhit wrote itself (HTTP 200 with an error code) is a
//       refusal. Then a person looks; it is not repeated by itself.
//   R6  Orders from before the marks are looked for by day, sum and the words this
//       site writes into the comments.
// While Rivhit does not answer an order waits as long as it takes; it never fails by itself.
//
// Pure logic: Rivhit and the database are injected. landing/tests/ordersPush.test.mjs.

import {
  type ListQuery, type RivhitListRow, type RivhitResult,
  NEW_QUOTE_SORT_CODE, QUOTE_DOC_TYPE, hundredths, israelDate, isReversal, lineTotalAgorot, normText, parseDocNumber,
} from '../quotes/engine.ts'
import type { NewCustomer } from './lib.ts'

export const SETTLE_MS = 10 * 60_000
export const COMMENT = 'הזמנה מאתר כרם טויס'
const MINUTE = 60_000
/** Minutes until the next try. The last one repeats. */
const WAIT = [2, 2, 4, 8, 15]
/** After so many "you sent this already" without a document to be found, a person looks. */
const MAX_LOST = 4

export type OrderItem = { name: string | null; sku: string | null; quantity: number; price: number | string; item_id: number | null }
export type OrderRow = {
  id: string; user_id: string | null; customer_id: number | null; customer_name: string | null; new_customer?: NewCustomer | null; total: number | string; note: string | null; created_at: string
  state: string; marker: string; legacy: boolean; ref_no: number; attempts: number
  first_at: string | null; last_at: string | null; customer_at: string | null; told_at: string | null; agent_id: number | null
  items: OrderItem[]
}
export type Patch = Partial<{
  state: 'waiting' | 'unsure' | 'refused' | 'stuck' | 'sent'
  ref_no: number; attempts: number; first_at: string | null; last_at: string | null; next_at: string; customer_at: string | null; told_at: string
  note: string | null; error: string | null; doc_id: number; doc_link: string; customer_id: number
}>
/** What came of looking for his customer card. `down`: Rivhit does not answer, so the other orders need not try. `nothingMade`: Rivhit
 *  said clearly that it opened no card, so nobody has to wait for one. */
export type Card = { kind: 'ok'; id: number; agent_id?: number | null } | { kind: 'wait'; why: string; down?: boolean } | { kind: 'refused'; why: string; nothingMade?: boolean }
/** Right before a new card is asked for: the time and who it is for are saved then, as with a document (R1). */
export type BeginCard = (keys: string[], readAt: string) => Promise<'go' | 'wait' | 'lost'>

export type Deps = {
  db: {
    due(): Promise<string[]>
    claim(id: string, token: string, person: boolean): Promise<OrderRow | null>
    save(id: string, token: string, patch: Patch, release: boolean): Promise<boolean>
    taken(numbers: number[], but: string): Promise<number[]>
    beginCard(id: string, token: string, keys: string[], readAt: string): Promise<'go' | 'wait' | 'lost'>
  }
  rivhit: {
    documentNew(body: Record<string, unknown>): Promise<RivhitResult<{ document_number?: unknown; document_link?: unknown } | null>>
    documentList(q: ListQuery): Promise<RivhitResult<RivhitListRow[]>>
  }
  /** card.ts has the rules. */
  card(o: OrderRow, begin: BeginCard): Promise<Card>
  now?: () => Date
  uuid?: () => string
}
/** down: Rivhit did not answer, so the other orders need not try now. */
export type PushResult = { id: string; outcome: 'sent' | 'waiting' | 'unsure' | 'refused' | 'stuck' | 'busy'; doc_id?: number; link?: string; error?: string; down?: boolean; order?: OrderRow }

const NO_ANSWER = 'רווחית לא עונה כרגע'
const UNCLEAR = 'רווחית לא אישרה את ההזמנה. בודקים אם היא נקלטה, לפני ששולחים שוב'

/** The document. The same shape as a new quote from the quotes screen, which was checked live line by line. */
export function buildDoc(o: OrderRow, customerId: number, agentId: number): { ok: true; body: Record<string, unknown> } | { ok: false; why: string } {
  if (!o.items?.length) return { ok: false, why: 'אין מוצרים בהזמנה' }
  let sum = 0
  const items: Record<string, unknown>[] = []
  for (const it of o.items) {
    const q = hundredths(it.quantity), p = hundredths(it.price)
    if (q === null || q <= 0 || p === null || p < 0) return { ok: false, why: 'יש שורה עם כמות או מחיר לא תקינים' }
    sum += lineTotalAgorot(q, p)
    items.push({
      item_id: Number(it.item_id) || 0, catalog_number: '', quantity: q / 100, price_nis: p / 100, bruto_price_nis: p / 100,
      storage_id: 1, description: String(it.name ?? '').slice(0, 100),
    })
  }
  if (sum !== hundredths(o.total)) return { ok: false, why: 'סכום ההזמנה לא תואם לשורות שלה' }
  return {
    ok: true,
    body: {
      document_type: QUOTE_DOC_TYPE, customer_id: customerId, agent_id: agentId, sort_code: NEW_QUOTE_SORT_CODE, price_include_vat: true,
      comments: (COMMENT + (normText(o.note) ? ` — ${o.note!.trim()}` : '')).slice(0, 200), order: o.marker, items,
      send_mail: false, create_customer: false, create_items: false, no_update_inventory: true,
      prevent_duplicates: true, request_reference: o.ref_no ? `${o.id}-${o.ref_no}` : o.id,
    },
  }
}

type Found = { number: number; customer: number; link: string }
/** The document of this order, if there is one. null = could not look. Also under another customer: somebody may have moved it. */
async function look(deps: Deps, o: OrderRow, now: Date): Promise<Found[] | null> {
  const r = await deps.rivhit.documentList({ fromDate: israelDate(new Date(Date.parse(o.created_at)), -1), toDate: israelDate(now, 1) })
  if (r.kind !== 'ok' || !Array.isArray(r.data)) return null
  const quotes = r.data.filter((d) => Number(d.document_type) === QUOTE_DOC_TYPE && !isReversal(d) && parseDocNumber(d.document_number))
  const as = (d: RivhitListRow): Found => ({ number: parseDocNumber(d.document_number)!, customer: Number(d.customer_id), link: '' })
  const marked = quotes.filter((d) => normText(d.order) === o.marker).map(as)
  if (marked.length || !o.legacy) return marked.sort((a, b) => a.number - b.number)
  const alike = quotes.filter((d) => !normText(d.order) && normText(d.comments).startsWith(COMMENT) && hundredths(d.amount) === hundredths(o.total)).map(as)
  if (!alike.length) return []
  const taken = new Set(await deps.db.taken(alike.map((x) => x.number), o.id))
  return alike.filter((x) => !taken.has(x.number)).sort((a, b) => a.number - b.number)
}

export async function pushOrder(deps: Deps, id: string, person: boolean): Promise<PushResult> {
  const token = (deps.uuid ?? (() => crypto.randomUUID()))()
  const o = await deps.db.claim(id, token, person)
  if (!o) return { id, outcome: 'busy' }
  const now = () => (deps.now ? deps.now() : new Date())
  const later = (minutes: number) => new Date(now().getTime() + minutes * MINUTE).toISOString()
  const attempts = o.attempts + 1
  const pause = WAIT[Math.min(attempts, WAIT.length) - 1]

  const end = async (patch: Patch, r: Omit<PushResult, 'id' | 'order'>): Promise<PushResult> =>
    ((await deps.db.save(id, token, { attempts, ...patch }, true)) ? { id, order: o, ...r } : { id, outcome: 'busy' })
  const wait = (state: 'waiting' | 'unsure', error: string, minutes = pause, down = false) =>
    end({ state, error, next_at: later(minutes) }, { outcome: state, error, down })
  const sent = (f: Found, wanted: number | null) => end({
    state: 'sent', error: null, doc_id: f.number, doc_link: f.link,
    // Never repaired by itself: a person decides which of the two is right.
    note: wanted !== null && f.customer && f.customer !== wanted ? `ברווחית ההזמנה רשומה על לקוח ${f.customer}, ובאתר על לקוח ${wanted}` : null,
  }, { outcome: 'sent', doc_id: f.number, link: f.link })

  // R2, R3, R6. Before his card is looked for: a found document needs nothing else.
  const mayBeThere = !!o.first_at || o.legacy
  if (mayBeThere) {
    const found = await look(deps, o, now())
    if (!found) return wait(o.first_at ? 'unsure' : 'waiting', o.first_at ? UNCLEAR : NO_ANSWER, pause, true)
    if (found.length) return sent(found[0], o.customer_id)
    const since = Date.parse(o.last_at ?? o.created_at)
    if (now().getTime() - since < SETTLE_MS) return wait('unsure', UNCLEAR, Math.max(1, Math.ceil((since + SETTLE_MS - now().getTime()) / MINUTE)))
  }

  // Before a card is opened for an order that cannot go out.
  const whole = buildDoc(o, 0, 0)
  if (!whole.ok) return end({ state: 'refused', error: whole.why }, { outcome: 'refused', error: whole.why })

  let customerId = o.customer_id, agentId = Number(o.agent_id) || 0
  if (customerId === null) {
    const c = await deps.card(o, (keys, readAt) => deps.db.beginCard(id, token, keys, readAt))
    if (c.kind === 'wait') return wait('waiting', c.why, pause, !!c.down)
    if (c.kind === 'refused') return end({ state: 'refused', error: c.why, ...(c.nothingMade ? { customer_at: null } : {}) }, { outcome: 'refused', error: c.why })
    customerId = c.id
    agentId = Number(c.agent_id) || 0
    // Before the document leaves: from here on it is an order for this card like any other.
    if (o.new_customer && !(await deps.db.save(id, token, { customer_id: c.id }, false))) return { id, outcome: 'busy' }
  }
  const doc = buildDoc(o, customerId, agentId)
  if (!doc.ok) return end({ state: 'refused', error: doc.why }, { outcome: 'refused', error: doc.why })

  // R1
  const at = now().toISOString()
  if (!(await deps.db.save(id, token, { state: 'unsure', first_at: o.first_at ?? at, last_at: at, attempts, error: UNCLEAR, next_at: later(pause) }, false))) return { id, outcome: 'busy' }
  const r = await deps.rivhit.documentNew(doc.body)
  if (r.kind === 'ok') {
    const number = parseDocNumber(r.data?.document_number)
    if (number) return sent({ number, customer: customerId, link: typeof r.data?.document_link === 'string' ? r.data.document_link : '' }, customerId)
  }
  // Nothing left this server at all.
  if (r.kind === 'unsure' && r.why === 'not_sent') return end({ state: 'refused', first_at: o.first_at, last_at: o.last_at, error: 'ההזמנה גדולה מדי לשליחה אחת' }, { outcome: 'refused', error: 'ההזמנה גדולה מדי לשליחה אחת' })
  if (r.kind === 'unsure') return wait('unsure', UNCLEAR, pause, true)

  // It answered, so it can be asked: is the document there after all?
  const found = await look(deps, { ...o, legacy: false }, now())
  if (found?.length) return sent(found[0], customerId)
  // A general error of Rivhit's own says nothing about this order: it goes again a few times before a person is called.
  if (r.kind === 'refused' && found && !(r.sick && attempts < MAX_LOST)) return end({ state: 'refused', first_at: null, last_at: null, ref_no: o.ref_no + 1, error: r.message }, { outcome: 'refused', error: r.message })
  if (r.kind === 'duplicate' && found && attempts >= MAX_LOST) {
    const why = 'רווחית אומרת שההזמנה כבר נקלטה, אבל היא לא נמצאת שם. בדקו ברווחית לפני ששולחים שוב'
    return end({ state: 'stuck', error: why }, { outcome: 'stuck', error: why })
  }
  return wait('unsure', UNCLEAR, pause, !found)
}

/** Everything that waits. Stops at the first sign that Rivhit is down: the others wait anyway. */
export async function runDue(deps: Deps, deadline: number): Promise<PushResult[]> {
  const out: PushResult[] = []
  for (const id of await deps.db.due()) {
    // One order takes about 100 seconds at the worst: search, cards, new card, document, search. A call that is cut off ends it.
    if ((deps.now ? deps.now().getTime() : Date.now()) > deadline) break
    const r = await pushOrder(deps, id, false)
    out.push(r)
    if (r.down) break
  }
  return out
}
