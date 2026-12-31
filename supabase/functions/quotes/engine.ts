// quotes/engine.ts — sends an approved price-quote correction to Rivhit.
//
// Rivhit has no "update quote" call. A correction is a NEW quote plus a
// cancellation of the old one, so the two ways to do harm are:
//   1. making two new quotes from one correction;
//   2. cancelling the old quote without a correct new one.
// Every order of steps below exists to rule those out. The numbered steps are
// the ones of docs/quotes/CONTRACT.md ("sendCorrection"); S1-S10 are its safety
// rules and L1-L3 its facts from the live Rivhit.
//
// Pure logic: Rivhit and the database are injected, there is no Deno API here,
// and landing/tests/quotesEngine.test.mjs runs this file in node.

export const QUOTE_DOC_TYPE = 6
export const MAX_ATTEMPTS = 5
export const MAX_PAYLOAD_BYTES = 60 * 1024
export const MAX_COMMENTS = 500
export const NEW_QUOTE_SORT_CODE = 993
export const MARKER_PREFIX = 'KT-'
/** A New that got no answer may still land. Before this much time "no document found" proves nothing. */
export const NEW_SETTLE_MS = 10 * 60_000
/**
 * L3: Rivhit cancels a cancelled quote again without a word and makes a second
 * reversal. A Cancel without a clear answer may still land, so another one is
 * sent only when the source was read as live this long after the last one left.
 */
export const CANCEL_SETTLE_MS = 2 * 60_000
/**
 * A New or Cancel leaves at most this long after the settings were read (S1), or
 * a stop pressed meanwhile would be missed. For Cancel the wait above is also
 * counted from the saved cancel_started_at, so it must leave right after it.
 */
const WRITE_LEAVE_MS = 15_000
/** L2: how Rivhit starts the comments of the document it makes when a quote is cancelled. */
export const REVERSAL_PREFIX = 'ביטול הצעת מחיר '
/** Rivhit's id for the shekel. Anything else is refused by preflight. */
const NIS_CURRENCY = ['1', 'NIS', 'ILS']

// ---------------------------------------------------------------------------
// Rivhit
// ---------------------------------------------------------------------------

/**
 * ok        - done.
 * refused   - HTTP 200, valid JSON, an error code that is not -107: certain that nothing was made.
 * duplicate - -107: this request_reference was already used.
 * unsure    - anything else. A write may or may not have happened.
 */
export type RivhitResult<T> =
  | { kind: 'ok'; data: T }
  /** `sick`: a general error of Rivhit's own (500, 401…) without a reason. In the outage of 27.12.2026 it answered like that for three days. */
  | { kind: 'refused'; code: number; message: string; sick?: boolean }
  | { kind: 'duplicate'; message: string }
  | { kind: 'unsure'; why: 'timeout' | 'network' | 'rate_limited' | 'http' | 'bad_json' | 'not_sent'; message: string }

export interface RivhitItem {
  line: number
  item_id: number
  catalog_number?: string | null
  description?: string | null
  quantity: number
  bruto_price_nis: number
  price_nis: number
  total_line: number
  storage_id?: number | null
  price_mtc?: number | null
  [k: string]: unknown
}

export interface RivhitDetails {
  items: RivhitItem[]
  document_number: string | number
  customer_id: number
  customer_name?: string | null
  agent_id?: number | null
  sort_code?: number | null
  comments?: string | null
  order?: string | null
  price_include_vat: boolean
  document_total: number
  discount_amount?: number | null
  discount_percent?: number | null
  currency_id?: number | string | null
  project_id?: number | null
  is_cancelled: boolean
  is_closed: boolean
  [k: string]: unknown
}

/** One raw row of Document.List (field names are Rivhit's). */
export interface RivhitListRow {
  document_type: number
  document_number: number
  customer_id?: number
  order?: string | null
  comments?: string | null
  is_cancelled?: boolean
  is_closed?: boolean
  [k: string]: unknown
}

export interface ListQuery {
  customerId?: number
  number?: number
  /** DD/MM/YYYY */
  fromDate: string
  toDate: string
}

export interface NewDocItem {
  item_id: number
  catalog_number: string
  quantity: number
  bruto_price_nis: number
  price_nis: number
  storage_id: number
  description: string
}

/** The document itself, before it has a request reference. */
export interface NewDocBody {
  document_type: number
  customer_id: number
  /** Both or neither (splitName). Without them Rivhit takes the name from the customer card. */
  last_name?: string
  first_name?: string
  /** What the old quote says. A field it does not have is not sent, and Rivhit takes it from the customer card. */
  address?: string
  city?: string
  phone?: string
  agent_id: number
  sort_code: number
  comments: string
  order: string
  price_include_vat: boolean
  items: NewDocItem[]
  send_mail: false
  create_customer: false
  create_items: false
  /** true for a quote. An invoice takes from the stock and a credit note gives back, as when they are made in Rivhit. */
  no_update_inventory: boolean
  prevent_duplicates: true
  /** Not for a quote. DD/MM/YYYY. */
  due_date?: string
}

/** What is stored in quote_corrections.new_payload and sent. */
export interface NewDocPayload extends NewDocBody { request_reference: string }

export interface Rivhit {
  /** check_only: creates nothing. The adapter removes request_reference and prevent_duplicates. */
  documentCheck(body: NewDocBody): Promise<RivhitResult<unknown>>
  documentNew(payload: NewDocPayload): Promise<RivhitResult<{ document_number?: number | string } | null>>
  documentCancel(number: number, comments: string, requestRef: string): Promise<RivhitResult<unknown>>
  documentDetails(number: number): Promise<RivhitResult<RivhitDetails>>
  /** Quotes only (type 6). */
  documentList(q: ListQuery): Promise<RivhitResult<RivhitListRow[]>>
}

// ---------------------------------------------------------------------------
// Database (implemented in db.ts over the service-role SQL functions)
// ---------------------------------------------------------------------------

export type CorrectionStatus =
  | 'draft' | 'submitted' | 'rejected' | 'approved' | 'sending' | 'unknown' | 'created'
  | 'needs_attention' | 'failed' | 'done' | 'cancelled'

export interface CorrectionLine {
  src_line: number | null
  item_id: number
  quantity: number
  price_nis: number | null
  price_source?: string
  description?: string | null
  catalog_number?: string | null
}

export interface ExpectedLine {
  item_id: number
  quantity: number
  price_nis: number
  bruto_price_nis: number
  description: string
  storage_id: number
  total_line: number
}

/** The S5 fields of a document. Stored in quote_corrections.expected. */
export interface ExpectedDoc {
  customer_id: number
  /** Not set for a `new` quote: Rivhit fills it from the customer card. */
  customer_name?: string
  agent_id: number
  sort_code: number
  price_include_vat: boolean
  comments: string
  order: string
  lines: ExpectedLine[]
  document_total: number
}

/** The quote_corrections columns the engine reads (numeric columns as JS numbers or numeric strings). */
export interface CorrectionRow {
  id: string
  kind: 'correction' | 'new'
  source_number: number | null
  customer_id: number
  customer_name: string | null
  base_hash: string | null
  base_snapshot: RivhitDetails | null
  lines: CorrectionLine[]
  total_nis: number | string | null
  comments: string | null
  status: CorrectionStatus
  request_ref: string | null
  order_marker: string | null
  new_payload: NewDocPayload | null
  expected: ExpectedDoc | null
  new_started_at: string | null
  new_number: number | null
  cancel_ref: string | null
  cancel_started_at: string | null
  claim_token: string | null
  claimed_at: string | null
  attempts: number
  last_error: string | null
  created_at: string
  version: number
}

/** Everything quotes_engine_update may be asked to write. `claim_token: null` releases the claim. */
export interface EnginePatch {
  status?: CorrectionStatus
  request_ref?: string
  order_marker?: string
  new_payload?: NewDocPayload
  expected?: ExpectedDoc
  new_started_at?: string | null
  new_number?: number
  cancel_ref?: string
  cancel_started_at?: string
  attempts?: number
  last_error?: string | null
  resolve_note?: string
  finished_at?: string
  claim_token?: null
}

export interface Settings {
  writes_enabled: boolean
  /** null = everyone, [] = nobody */
  allowed_customer_ids: number[] | null
}

export interface AuditRow {
  id: string
  kind: 'correction' | 'new'
  source_number: number | null
  new_number: number
  expected: ExpectedDoc
  /** quotes.replaced_by of the new document is set: our own later correction replaced it. */
  new_replaced: boolean
}

export type AlertKind = 'changed_in_rivhit' | 'source_not_cancelled' | 'missing' | 'source_changed_late' | 'not_copied'

/** Methods throw on a database error, except where the return value says otherwise. */
export interface Db {
  /** Fresh from the table every time; null when the row is missing. Never cached. */
  getSettings(): Promise<Settings | null>
  /** customers.agent_id for a rivhit customer id, or 0. */
  customerAgentId(customerId: number): Promise<number>
  /** Plain read, no claim. */
  getCorrection(id: string): Promise<CorrectionRow | null>
  /** quotes_made_by: the unfinished correction that made this quote, by its number or by our marker in `order`. */
  madeBy(number: number, order: string): Promise<{ id: string; source_number: number | null } | null>
  /** quotes.replaced_by: the quote that took the place of this one. */
  replacedBy(number: number): Promise<number | null>
  /** quotes_claim. The row returned is the row AFTER the claim. null = not claimable now. */
  claim(id: string, token: string, purpose: 'send' | 'resolve'): Promise<CorrectionRow | null>
  /** quotes_engine_update. false = the claim was lost. */
  engineUpdate(id: string, token: string, patch: EnginePatch, event: string, detail: Record<string, unknown>): Promise<boolean>
  /** quotes_finish_correction. false = the claim was lost. */
  finishCorrection(a: {
    id: string
    token: string
    newDetails: RivhitDetails
    newHash: string
    sourceDetails: RivhitDetails | null
    sourceHash: string | null
    expected: ExpectedDoc | null
    note: string | null
  }): Promise<boolean>
  /** quotes_store_details */
  storeDetails(number: number, details: RivhitDetails, hash: string): Promise<{ dropped_marks: unknown[] }>
  /** quotes_upsert_list, with the raw Document.List rows. */
  upsertList(rows: RivhitListRow[]): Promise<void>
  /** quotes_due */
  due(): Promise<string[]>
  /** `done` corrections finished at or after `sinceIso`, oldest audited_at first (never audited = first). */
  auditRows(sinceIso: string): Promise<AuditRow[]>
  /** Writes audited_at only. The row is final, so there is no claim to hold. */
  markAudited(id: string, atIso: string): Promise<void>
  /** quotes_raise_alert */
  raiseAlert(correctionId: string, quoteNumber: number, kind: AlertKind, message: string, detail: Record<string, unknown>): Promise<void>
}

/**
 * Another document than a price quote (functions/documents: a tax invoice, a credit note), sent by the very same steps.
 * Without it everything here is about quotes. The adapter in `rivhit` reads and cancels documents of the same type.
 */
export interface Paper {
  type: number
  build(c: CorrectionRow, snapshot: RivhitDetails | null, marker: string, agentId: number): { payload: NewDocBody; expected: ExpectedDoc }
  /** Rivhit writes it on the document that takes the old one away. */
  cancelNote(newNumber: number): string
}

export interface Deps {
  db: Db
  rivhit: Rivhit
  /** true when env QUOTES_RIVHIT_WRITES is 'off'. */
  envOff: boolean
  now?: () => Date
  uuid?: () => string
  marker?: () => string
  paper?: Paper
}

const nowOf = (d: Deps) => (d.now ? d.now() : new Date())
const uuidOf = (d: Deps) => (d.uuid ? d.uuid() : crypto.randomUUID())

/** KT- + 8 base32 characters (40 random bits). */
export function randomMarker(): string {
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  const bytes = crypto.getRandomValues(new Uint8Array(8))
  return MARKER_PREFIX + Array.from(bytes, (b) => abc[b & 31]).join('')
}

// ---------------------------------------------------------------------------
// Numbers and text
// ---------------------------------------------------------------------------

/** Exact hundredths of a number, or null when it has more than two decimals or is not a number. */
export function hundredths(v: unknown): number | null {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null
  const n = Number(v)
  if (!Number.isFinite(n)) return null
  const h = Math.round(n * 100)
  if (!Number.isSafeInteger(h) || Math.abs(n * 100 - h) > 1e-4) return null
  return h === 0 ? 0 : h
}

/** quantity (hundredths) x price (agorot) / 100, rounded half away from zero. BigInt: the product can pass 2^53. */
export function lineTotalAgorot(q100: number, priceAgorot: number): number {
  const p = BigInt(q100) * BigInt(priceAgorot)
  const abs = p < 0n ? -p : p
  const r = Number((abs + 50n) / 100n)
  return p < 0n && r !== 0 ? -r : r
}

/** Text is compared after CRLF -> LF and trimming; null equals ''. */
export function normText(v: unknown): string {
  return v === null || v === undefined ? '' : String(v).replace(/\r\n/g, '\n').trim()
}

/** A customer name for comparing and hashing: a run of spaces counts as one. */
export function normName(v: unknown): string {
  return normText(v).replace(/\s+/g, ' ')
}

/**
 * L1: Rivhit shows a document's customer as `last_name + ' ' + first_name` and
 * fills a missing or empty first_name from the customer card. So the whole name
 * in last_name would double the first name. The last word goes into first_name;
 * a name of one word sends neither field, and the card's name is used.
 */
export function splitName(v: unknown): { last_name?: string; first_name?: string } {
  const m = normText(v).match(/^([\s\S]*\S)\s+(\S+)$/)
  return m ? { last_name: m[1], first_name: m[2] } : {}
}

/** A number as stable text for comparing and hashing. Not rounded to agorot: 12.504 is not 12.50. */
function numText(v: unknown): string {
  if (v === null || v === undefined || v === '') return '0'
  const n = Number(v)
  if (!Number.isFinite(n)) return `?${String(v)}`
  const r = Math.round(n * 1e6) / 1e6
  return String(r === 0 ? 0 : r)
}

function flag(v: unknown): boolean | null {
  if (v === true || v === 1 || v === 'true' || v === '1') return true
  if (v === false || v === 0 || v === 'false' || v === '0') return false
  return null
}

/**
 * L2: cancelling a quote makes another type 6 document with the same customer,
 * order (so also our marker) and lines, and negative prices. It is not a quote
 * and never counts as ours. The sign decides nothing: a real quote can be negative.
 */
export function isReversal(d: { comments?: unknown; is_closed?: unknown }): boolean {
  return flag(d.is_closed) === true && normText(d.comments).startsWith(REVERSAL_PREFIX)
}

/** 7741 from 7741, '7741' or '06/007741'. */
export function parseDocNumber(v: unknown): number | null {
  const m = String(v ?? '').trim().match(/^(?:\d+\/)?0*(\d+)$/)
  const n = m ? Number(m[1]) : 0
  return Number.isSafeInteger(n) && n > 0 ? n : null
}

export function byteLength(s: string): number {
  return new TextEncoder().encode(s).length
}

/**
 * JSON with sorted keys. jsonb does not keep key order, so this is what makes a
 * resend of the stored payload the same bytes as the first send (S6).
 */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map((x) => canonicalJson(x === undefined ? null : x)).join(',')}]`
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>
    return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`
  }
  return JSON.stringify(v)
}

/** DD/MM/YYYY of the calendar day in Israel, `addDays` later. */
export function israelDate(at: Date, addDays = 0): string {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(at)
  const get = (t: string) => Number(p.find((x) => x.type === t)!.value)
  return dmy(new Date(Date.UTC(get('year'), get('month') - 1, get('day') + addDays)))
}
function dmy(d: Date): string {
  const two = (n: number) => String(n).padStart(2, '0')
  return `${two(d.getUTCDate())}/${two(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}`
}

// ---------------------------------------------------------------------------
// Documents: hash, compare, preflight, build
// ---------------------------------------------------------------------------

export async function hashDetails(d: RivhitDetails): Promise<string> {
  const canon = [
    numText(d.customer_id), numText(d.agent_id), numText(d.sort_code), String(flag(d.price_include_vat)),
    normText(d.comments), normText(d.order), numText(d.discount_amount), numText(d.discount_percent),
    normText(d.currency_id), numText(d.project_id), numText(d.document_total), normName(d.customer_name),
    d.items.map((i) => [
      numText(i.item_id), numText(i.quantity), numText(i.price_nis), numText(i.bruto_price_nis),
      normText(i.description), numText(i.storage_id), numText(i.total_line),
    ]),
  ]
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(canon)))
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('')
}

/** A document that exists, in `expected` form. */
export function expectedFromDetails(d: RivhitDetails): ExpectedDoc {
  const n = (v: unknown) => Number(v ?? 0)
  return {
    customer_id: n(d.customer_id), customer_name: normName(d.customer_name), agent_id: n(d.agent_id), sort_code: n(d.sort_code),
    price_include_vat: flag(d.price_include_vat) === true,
    comments: normText(d.comments), order: normText(d.order),
    lines: d.items.map((i) => ({
      item_id: n(i.item_id), quantity: n(i.quantity), price_nis: n(i.price_nis), bruto_price_nis: n(i.bruto_price_nis),
      description: normText(i.description), storage_id: n(i.storage_id), total_line: n(i.total_line),
    })),
    document_total: n(d.document_total),
  }
}

export interface Diff { field: string; line?: number; expected: string; actual: string }

/** S5. An empty list = the document is exactly what we meant. `line` is the position, from 1. */
export function compareDoc(expected: ExpectedDoc, d: RivhitDetails, skip: string[] = []): Diff[] {
  const out: Diff[] = []
  const short = (s: string) => (s.length > 120 ? `${s.slice(0, 120)}…` : s)
  const check = (field: string, a: string, b: string, line?: number) => {
    if (a !== b && !skip.includes(field)) out.push({ field, ...(line ? { line } : {}), expected: short(a), actual: short(b) })
  }
  check('customer_id', numText(expected.customer_id), numText(d.customer_id))
  if (typeof expected.customer_name === 'string') check('customer_name', normName(expected.customer_name), normName(d.customer_name))
  check('agent_id', numText(expected.agent_id), numText(d.agent_id))
  check('sort_code', numText(expected.sort_code), numText(d.sort_code))
  check('price_include_vat', String(expected.price_include_vat), String(flag(d.price_include_vat)))
  check('comments', normText(expected.comments), normText(d.comments))
  check('order', normText(expected.order), normText(d.order))
  check('line_count', String(expected.lines.length), String(d.items.length))
  for (let i = 0; i < Math.min(expected.lines.length, d.items.length); i++) {
    const e = expected.lines[i]
    const a = d.items[i]
    for (const f of ['item_id', 'quantity', 'price_nis', 'bruto_price_nis', 'storage_id', 'total_line'] as const) {
      check(f, numText(e[f]), numText(a[f]), i + 1)
    }
    check('description', normText(e.description), normText(a.description), i + 1)
  }
  check('document_total', numText(expected.document_total), numText(d.document_total))
  return out
}

export type BuildCode = 'PREFLIGHT' | 'CUSTOMER_MISMATCH'
export class BuildError extends Error {
  code: BuildCode
  /** Plain Hebrew, may be shown to the user. */
  reason: string
  constructor(code: BuildCode, reason: string) {
    super(code)
    this.name = 'BuildError'
    this.code = code
    this.reason = reason
  }
}
export const refuse = (reason: string): never => { throw new BuildError('PREFLIGHT', reason) }

/** Rivhit's `order` field will hold our marker, so a customer order number moves to the comments. */
function withOrderNote(comments: string, sourceOrder: unknown): string {
  const order = normText(sourceOrder)
  if (!order || order.startsWith(MARKER_PREFIX)) return comments
  const note = `הזמנה: ${order}`
  return normText(comments) ? `${comments.replace(/\s+$/, '')}\n${note}` : note
}

export type BuildInput = Pick<CorrectionRow, 'kind' | 'customer_id' | 'lines' | 'comments'>

/**
 * Builds the document and what Rivhit must answer when it is read back. Uses
 * only what was approved: the snapshot and the lines fixed in the row (S10).
 */
export function buildNewDoc(
  c: BuildInput, snapshot: RivhitDetails | null, marker: string, agentId = 0,
): { payload: NewDocBody; expected: ExpectedDoc } {
  if ((c.kind === 'correction') !== !!snapshot) refuse('חסר העתק של ההצעה המקורית')
  if (snapshot && Number(snapshot.customer_id) !== Number(c.customer_id)) {
    throw new BuildError('CUSTOMER_MISMATCH', 'הלקוח בתיקון שונה מהלקוח בהצעה')
  }
  const items: NewDocItem[] = []
  const lines: ExpectedLine[] = []
  let total = 0
  const add = (it: Omit<NewDocItem, 'quantity' | 'price_nis' | 'bruto_price_nis'>, q: unknown, price: unknown, bruto: unknown) => {
    const q100 = hundredths(q)
    const p = hundredths(price)
    const b = hundredths(bruto)
    if (q100 === null || p === null || b === null) return refuse('יש שורה עם כמות או מחיר לא תקינים')
    const t = lineTotalAgorot(q100, p)
    total += t
    if (!Number.isSafeInteger(t) || !Number.isSafeInteger(total)) return refuse('הסכום גדול מדי')
    items.push({ ...it, quantity: q100 / 100, bruto_price_nis: b / 100, price_nis: p / 100 })
    lines.push({
      item_id: it.item_id, quantity: q100 / 100, price_nis: p / 100, bruto_price_nis: b / 100,
      description: it.description, storage_id: it.storage_id, total_line: t / 100,
    })
  }

  const wanted = new Map<number, CorrectionLine>()
  const added: CorrectionLine[] = []
  for (const l of c.lines) {
    if (l.src_line === null || l.src_line === undefined) { added.push(l); continue }
    if (wanted.has(l.src_line)) refuse('שורה מההצעה מופיעה פעמיים בתיקון')
    wanted.set(l.src_line, l)
  }
  const seen = new Set<number>()
  for (const s of snapshot?.items ?? []) {
    if (seen.has(s.line)) refuse('מספרי השורות בהצעה המקורית כפולים')
    seen.add(s.line)
    const l = wanted.get(s.line)
    if (!l) continue // removed by the user
    if (Number(l.item_id) !== Number(s.item_id)) refuse('פריט בתיקון אינו תואם להצעה המקורית')
    if (l.price_nis === null || l.price_nis === undefined) refuse('חסר מחיר בשורה')
    const samePrice = hundredths(l.price_nis) === hundredths(s.price_nis)
    add({
      item_id: Number(s.item_id), catalog_number: String(s.catalog_number ?? ''),
      storage_id: Number(s.storage_id ?? 0), description: String(s.description ?? ''),
    }, l.quantity, l.price_nis, samePrice ? s.bruto_price_nis : l.price_nis)
  }
  for (const line of wanted.keys()) if (!seen.has(line)) refuse('שורה בתיקון לא קיימת בהצעה המקורית')
  for (const l of added) {
    if (!(Number.isSafeInteger(Number(l.item_id)) && Number(l.item_id) > 0)) refuse('פריט שנוסף אינו תקין')
    if (!((hundredths(l.price_nis) ?? 0) > 0)) refuse('חסר מחיר לפריט שנוסף')
    if (!((hundredths(l.quantity) ?? 0) > 0)) refuse('חסרה כמות לפריט שנוסף')
    add({
      item_id: Number(l.item_id), catalog_number: String(l.catalog_number ?? ''),
      storage_id: 1, description: String(l.description ?? ''),
    }, l.quantity, l.price_nis, l.price_nis)
  }
  if (items.length === 0) refuse('אין שורות בהצעה')

  const comments = withOrderNote(String(c.comments ?? snapshot?.comments ?? ''), snapshot?.order)
  if (comments.length > MAX_COMMENTS) refuse('ההערות ארוכות מדי (עד 500 תווים, כולל מספר ההזמנה)')
  // Once cancelled, such a quote could not be told from a reversal, and the search by marker would miss it.
  if (normText(comments).startsWith(REVERSAL_PREFIX)) refuse('ההערות מתחילות במילים "ביטול הצעת מחיר", וכך רווחית מסמנת מסמכי ביטול')
  const name = normName(snapshot?.customer_name)
  if (snapshot && !name) refuse('חסר שם הלקוח בהצעה')

  const head = {
    customer_id: Number(c.customer_id),
    agent_id: Number(snapshot ? snapshot.agent_id ?? 0 : agentId),
    sort_code: Number(snapshot ? snapshot.sort_code ?? 0 : NEW_QUOTE_SORT_CODE),
    price_include_vat: snapshot ? flag(snapshot.price_include_vat) === true : true,
    comments,
    order: marker,
  }
  return {
    payload: {
      document_type: QUOTE_DOC_TYPE,
      ...head,
      ...(snapshot ? { ...splitName(snapshot.customer_name), ...ownContact(snapshot) } : {}),
      items,
      send_mail: false,
      create_customer: false,
      create_items: false,
      no_update_inventory: true,
      prevent_duplicates: true,
    },
    expected: { ...head, ...(snapshot ? { customer_name: name } : {}), lines, document_total: total / 100 },
  }
}

/** Checked live: Document.New keeps these three on the document and leaves the customer card alone. */
export function ownContact(d: RivhitDetails): Pick<NewDocBody, 'address' | 'city' | 'phone'> {
  const all = { address: normText(d.customer_address), city: normText(d.customer_city), phone: normText(d.customer_phone) }
  return Object.fromEntries(Object.entries(all).filter(([, v]) => v !== ''))
}

const LOST_FIELDS: [string, string, (v: unknown) => string][] = [
  ['customer_address', 'הכתובת', normName],
  ['customer_city', 'העיר', normName],
  ['customer_phone', 'הטלפון', (v) => normText(v).replace(/\D/g, '')],
  ['reference', 'האסמכתא', (v) => normText(v).replace(/^0+$/, '')],
]
/**
 * What the old quote had of its own and the new one does not have: a reference,
 * or a contact field that Rivhit did not take. Only names: an address is never
 * shown or logged (S8).
 */
export function notCopied(source: RivhitDetails, fresh: RivhitDetails): string[] {
  return LOST_FIELDS.filter(([k, , norm]) => norm(source[k]) !== '' && norm(source[k]) !== norm(fresh[k])).map(([, name]) => name)
}

/** Can this quote be copied without losing anything? The reason is plain Hebrew. */
export function preflight(d: RivhitDetails | null | undefined): { ok: boolean; reason: string | null } {
  const no = (reason: string) => ({ ok: false, reason })
  if (!d || !Array.isArray(d.items)) return no('פרטי ההצעה לא נטענו')
  if (isReversal(d)) return no('זה מסמך ביטול של רווחית, לא הצעת מחיר')
  if (flag(d.is_cancelled) !== false) return no('ההצעה מבוטלת ברווחית')
  if (flag(d.is_closed) !== false) return no('ההצעה סגורה ברווחית')
  if (d.items.length === 0) return no('אין שורות בהצעה')
  if (flag(d.price_include_vat) !== true) return no('המחירים בהצעה אינם כוללים מע״מ')
  if (!NIS_CURRENCY.includes(normText(d.currency_id).toUpperCase())) return no('ההצעה אינה בשקלים')
  if (numText(d.discount_amount) !== '0' || numText(d.discount_percent) !== '0') return no('יש בהצעה הנחה כללית')
  if (numText(d.project_id) !== '0') return no('ההצעה משויכת לפרויקט')
  // The copy would open these lines again.
  if (d.items.some((i) => flag(i.is_closed) === true)) return no('חלק מהשורות בהצעה כבר סגורות ברווחית')
  if (d.items.some((i) => numText(i.price_mtc) !== '0')) return no('יש בהצעה מחיר במטבע חוץ')
  for (const i of d.items) {
    if (hundredths(i.quantity) === null || hundredths(i.price_nis) === null || hundredths(i.bruto_price_nis) === null) {
      return no('יש בהצעה כמות או מחיר עם יותר משתי ספרות אחרי הנקודה')
    }
  }
  try {
    const same: BuildInput = {
      kind: 'correction', customer_id: Number(d.customer_id), comments: null,
      lines: d.items.map((i) => ({ src_line: i.line, item_id: i.item_id, quantity: i.quantity, price_nis: i.price_nis })),
    }
    buildNewDoc(same, d, `${MARKER_PREFIX}AAAAAAAA`) // the length check includes the order note
    const { expected } = buildNewDoc(same, { ...d, order: '' }, '')
    if (compareDoc(expected, d, ['order']).length > 0) return no('הסכומים בהצעה אינם תואמים לשורות')
  } catch (e) {
    if (e instanceof BuildError) return no(e.reason)
    throw e
  }
  return { ok: true, reason: null }
}

// ---------------------------------------------------------------------------
// S1: may we send at all?
// ---------------------------------------------------------------------------

export function sendingAllowed(envOff: boolean, s: Settings | null, customerId: number): boolean {
  if (envOff !== false || !s || s.writes_enabled !== true) return false
  if (s.allowed_customer_ids === null) return true
  return Array.isArray(s.allowed_customer_ids) && s.allowed_customer_ids.map(Number).includes(Number(customerId))
}

/** Reads the settings now. An error is a no. */
export async function maySend(deps: Deps, customerId: unknown, c: CorrectionRow): Promise<boolean> {
  if (Number(customerId) !== Number(c.customer_id)) return false
  let s: Settings | null = null
  try { s = await deps.db.getSettings() } catch { return false }
  return sendingAllowed(deps.envOff, s, Number(customerId))
}

// ---------------------------------------------------------------------------
// Reading Rivhit
// ---------------------------------------------------------------------------

export type Doc = { details: RivhitDetails; hash: string; cancelled: boolean; closed: boolean }

/** null = could not be read, or the answer is not surely this document. */
export async function readDoc(deps: Deps, number: number): Promise<Doc | null> {
  const r = await deps.rivhit.documentDetails(number)
  return r.kind === 'ok' ? toDoc(r.data, number) : null
}
async function toDoc(d: RivhitDetails, number: number): Promise<Doc | null> {
  if (!d || typeof d !== 'object' || !Array.isArray(d.items) || parseDocNumber(d.document_number) !== number) return null
  const cancelled = flag(d.is_cancelled)
  const closed = flag(d.is_closed)
  // A missing flag must not read as "not cancelled": every decision below hangs on it.
  if (cancelled === null || closed === null) return null
  return { details: d, hash: await hashDetails(d), cancelled, closed }
}

/** S3. null = unchanged. */
export function sourceProblem(c: CorrectionRow, src: Doc): 'SOURCE_CANCELLED' | 'SOURCE_CLOSED' | 'SOURCE_CHANGED' | null {
  if (src.cancelled) return 'SOURCE_CANCELLED'
  if (src.closed) return 'SOURCE_CLOSED'
  return src.hash === c.base_hash ? null : 'SOURCE_CHANGED'
}

/** Keeps the cache fresh so the screen shows the real document. Never decides anything, so an error is ignored. */
async function cacheDoc(deps: Deps, number: number, doc: Doc): Promise<void> {
  try { await deps.db.storeDetails(number, doc.details, doc.hash) } catch { /* the next `details` call stores it */ }
}

/** A Cancel was sent and may still land. `lookedAt` = the moment before the source was read. */
export function cancelPending(c: CorrectionRow, lookedAt: number): boolean {
  return !!c.cancel_started_at && !(lookedAt - Date.parse(c.cancel_started_at) >= CANCEL_SETTLE_MS)
}

/**
 * Every quote that carries our marker, cancelled ones too. null = could not search.
 * A reversal carries the marker of the quote it cancels, but it is not a quote (L2).
 * The window starts at the creation of the correction: a resend moves
 * new_started_at forward, and a document of the first try must still be found.
 * `anyCustomer`: when the customer has none, look at everybody's quotes. Someone
 * may have moved ours to another customer before we found it.
 */
async function findByMarker(deps: Deps, c: CorrectionRow, marker: string, anyCustomer = false): Promise<{ number: number; cancelled: boolean }[] | null> {
  const starts = [c.created_at, c.new_started_at].map((t) => (t ? Date.parse(t) : NaN)).filter(Number.isFinite)
  const now = nowOf(deps)
  const from = new Date(Math.min(now.getTime(), ...starts))
  const dates = { fromDate: israelDate(from, -1), toDate: israelDate(now, 1) }
  const found = new Map<number, boolean>()
  for (const query of [{ customerId: Number(c.customer_id), ...dates }, ...(anyCustomer ? [dates] : [])]) {
    const r = await deps.rivhit.documentList(query)
    if (r.kind !== 'ok' || !Array.isArray(r.data)) return null
    for (const row of r.data) {
      const n = parseDocNumber(row.document_number)
      if (n && Number(row.document_type) === (deps.paper?.type ?? QUOTE_DOC_TYPE) && normText(row.order) === marker && !isReversal(row)) found.set(n, flag(row.is_cancelled) === true)
    }
    if (found.size > 0) break
  }
  return Array.from(found, ([number, cancelled]) => ({ number, cancelled }))
}

/**
 * The correction is about to be finished. What the old quote had and the new one
 * does not have is told to a person, never repaired. Raised before the finish, so
 * no crash in between can swallow it; raising it twice makes one alert.
 */
async function tellWhatWasLost(deps: Deps, c: CorrectionRow, src: Doc, doc: Doc): Promise<void> {
  if (src.hash !== c.base_hash) {
    // An office edit that got in between our last look and the cancellation.
    const diffs = c.base_snapshot ? compareDoc(expectedFromDetails(c.base_snapshot), src.details) : []
    await deps.db.raiseAlert(c.id, c.source_number!, 'source_changed_late',
      `הצעה ${c.source_number} שונתה ברווחית אחרי שהתיקון הוכן ולפני שבוטלה. השינוי הזה לא נמצא בהצעה החדשה ${c.new_number}. בדקו אם צריך להוסיף אותו.`,
      { hash: src.hash, count: diffs.length, diffs: diffs.slice(0, 20) })
  }
  const lost = notCopied(src.details, doc.details)
  if (lost.length > 0) {
    await deps.db.raiseAlert(c.id, c.new_number!, 'not_copied',
      `לא הכול עבר מהצעה ${c.source_number} להצעה החדשה ${c.new_number}. מה ששונה: ${lost.join(', ')}. בדקו ברווחית ותקנו שם אם צריך.`, { hash: `${doc.hash}:${lost.join()}` })
  }
}

// ---------------------------------------------------------------------------
// sendCorrection
// ---------------------------------------------------------------------------

/**
 * Is Rivhit there at all? Asked only after a question that got no answer, with a small one that it can always answer. When it answers
 * nobody, that is no fault of the document that waits.
 */
export async function isSilent(deps: Pick<Deps, 'rivhit' | 'now'>): Promise<boolean> {
  const today = israelDate(deps.now ? deps.now() : new Date())
  const r = await deps.rivhit.documentList({ fromDate: today, toDate: today })
  return r.kind === 'unsure' || (r.kind === 'refused' && r.sick === true)
}

export interface SendResult {
  id: string
  /** The status this run left behind; null when it did not own the row at the end. */
  status: CorrectionStatus | null
  error: string | null
  new_number: number | null
  stopped?: 'not_claimed' | 'claim_lost'
  /** Rivhit answers nobody: the others need not be tried now. */
  down?: boolean
}

export async function sendCorrection(deps: Deps, id: string): Promise<SendResult> {
  const { db, rivhit } = deps
  const token = uuidOf(deps)
  const claimed = await db.claim(id, token, 'send') // step 1
  if (!claimed) return { id, status: null, error: null, new_number: null, stopped: 'not_claimed' }
  const c: CorrectionRow = claimed
  const attempts = Number(c.attempts) || 0
  const lost = (): SendResult => ({ id, status: null, error: null, new_number: c.new_number, stopped: 'claim_lost' })

  /** Leaves `status` behind and releases the claim. */
  async function stop(status: CorrectionStatus, error: string, event: string, detail: Record<string, unknown> = {}, extra: EnginePatch = {}): Promise<SendResult> {
    const ok = await db.engineUpdate(id, token, { status, last_error: error, ...extra, claim_token: null }, event, { code: error, ...detail })
    return ok ? { id, status, error, new_number: c.new_number } : lost()
  }
  const off = (status: CorrectionStatus) => stop(status, 'SENDING_OFF', 'sending_off')
  /** S1, asked again before every write. `settingsAt` = when the last yes was asked for. */
  let settingsAt = 0
  const allowed = (customerId: unknown): Promise<boolean> => { settingsAt = nowOf(deps).getTime(); return maySend(deps, customerId, c) }
  const tooLate = () => nowOf(deps).getTime() - settingsAt > WRITE_LEAVE_MS
  /**
   * A miss that may heal by itself: counted, and after 5 a person (or `failed`) takes over. While Rivhit answers nobody nothing is
   * counted: an outage of three days leaves everything where it was, and it goes out when Rivhit is back.
   */
  async function miss(status: CorrectionStatus, atLimit: CorrectionStatus, error: string, detail: Record<string, unknown> = {}): Promise<SendResult> {
    if (await isSilent(deps)) return { ...(await stop(status, error, 'rivhit_down', detail)), down: true }
    const n = attempts + 1
    return stop(n >= MAX_ATTEMPTS ? atLimit : status, error, 'send_retry', { attempt: n, ...detail }, { attempts: n })
  }

  // Step 2: where did the last run stop?
  if (c.new_number) return await verifyAndReplace()
  if (c.new_started_at) return await resumeWithoutNumber()

  // Step 3: everything we can check without calling Rivhit.
  if (!(await allowed(c.customer_id))) return await off('approved')
  const marker = deps.marker ? deps.marker() : randomMarker()
  const requestRef = uuidOf(deps)
  let built: ReturnType<typeof buildNewDoc>
  try {
    if (c.kind === 'correction') {
      if (Number(c.base_snapshot?.customer_id) !== Number(c.customer_id)) throw new BuildError('CUSTOMER_MISMATCH', 'הלקוח בתיקון שונה מהלקוח בהצעה')
      const pf = preflight(c.base_snapshot)
      if (!pf.ok) throw new BuildError('PREFLIGHT', pf.reason ?? '')
    }
    const agentId = c.kind === 'new' ? await db.customerAgentId(c.customer_id) : 0
    built = (deps.paper?.build ?? buildNewDoc)(c, c.kind === 'correction' ? c.base_snapshot : null, marker, agentId)
  } catch (e) {
    if (e instanceof BuildError) return await stop('failed', `${e.code}:${e.reason}`, 'send_failed')
    throw e
  }
  const payload: NewDocPayload = { ...built.payload, request_reference: requestRef }
  const bytes = byteLength(canonicalJson(payload))
  if (bytes > MAX_PAYLOAD_BYTES) return await stop('failed', 'TOO_LARGE', 'send_failed', { bytes })
  if (hundredths(built.expected.document_total) !== hundredths(c.total_nis)) {
    return await stop('failed', 'TOTAL_MISMATCH', 'send_failed', { built: built.expected.document_total, approved: c.total_nis })
  }

  // Step 4: ask Rivhit whether it would accept the document.
  const check = await rivhit.documentCheck(built.payload)
  if (check.kind === 'refused') {
    const said = `RIVHIT_REFUSED:${check.message}`
    // A general error gives no reason and often passes: it is asked again before it counts as a no.
    if (check.sick) return await miss('approved', 'failed', said, { step: 'check', rivhit_code: check.code })
    return await stop('failed', said, 'send_failed', { rivhit_code: check.code })
  }
  if (check.kind !== 'ok') return await miss('approved', 'failed', 'RIVHIT_UNREACHABLE', { step: 'check' })

  // Step 5: the source must still be what the user corrected.
  if (c.kind === 'correction') {
    const src = await readDoc(deps, c.source_number!)
    if (!src) return await miss('approved', 'failed', 'RIVHIT_UNREACHABLE', { step: 'source' })
    const problem = sourceProblem(c, src)
    if (problem) {
      await cacheDoc(deps, c.source_number!, src)
      return await stop('failed', problem, 'send_failed')
    }
    // The source is the new quote of a correction that is not finished: the old quote of THAT one may be open too.
    const maker = await db.madeBy(c.source_number!, normText(src.details.order))
    if (maker) return await stop('failed', 'SOURCE_UNFINISHED', 'send_failed', { made_by: maker.id, made_from: maker.source_number })
  }
  if (!(await allowed(payload.customer_id))) return await off('approved')

  // Step 6: the proof is on disk before the call, so no crash can lose a document.
  const startedAt = nowOf(deps).toISOString()
  const saved = await db.engineUpdate(id, token, {
    request_ref: requestRef, order_marker: marker, new_payload: payload, expected: built.expected, new_started_at: startedAt, last_error: null,
  }, 'new_started', { order_marker: marker, lines: payload.items.length, total: built.expected.document_total })
  if (!saved) return lost()
  Object.assign(c, { request_ref: requestRef, order_marker: marker, new_payload: payload, expected: built.expected, new_started_at: startedAt })
  return await callNew(false) // step 7

  // ---- the steps that can also be reached by a resumed run

  async function callNew(resend: boolean): Promise<SendResult> {
    // The proof took long to save, so the yes is old: ask again. The row says "started" by now, so a no leaves it `unknown`.
    if (tooLate()) {
      if (!(await allowed(c.new_payload!.customer_id))) return await off('unknown')
      if (tooLate()) return await miss('unknown', 'needs_attention', 'NEW_TIMEOUT', { step: 'settings', answer: 'not_sent' })
    }
    const r = await rivhit.documentNew(c.new_payload!)
    const number = r.kind === 'ok' ? parseDocNumber(r.data?.document_number) : null
    if (number) return (await saveNumber(number, 'new_created')) ? await verifyAndReplace() : lost()

    // No number. The document may exist, so look for it, but never send again in this run. Also after a refusal:
    // nobody has checked live that an error answer always means "not made", and `failed` lets people send again.
    const error = r.kind === 'refused' ? `RIVHIT_REFUSED:${r.message}` : r.kind === 'duplicate' ? 'DUPLICATE_REF' : 'NEW_TIMEOUT'
    const found = await findByMarker(deps, c, c.order_marker!, r.kind === 'duplicate')
    if (found && found.length > 1) return await several(found)
    if (found && found.length === 1) return (await saveNumber(found[0].number, 'new_found')) ? await verifyAndReplace() : lost()
    if (found && r.kind === 'refused' && !r.sick) {
      // On a resend an earlier try may still land, so only a person may close it.
      if (resend) return await stop('needs_attention', error, 'needs_attention', { rivhit_code: r.code })
      return await stop('failed', error, 'send_failed', { rivhit_code: r.code }, { new_started_at: null })
    }
    return await miss('unknown', 'needs_attention', error, { searched: found !== null })
  }

  async function saveNumber(number: number, event: string): Promise<boolean> {
    const ok = await db.engineUpdate(id, token, { new_number: number, status: 'created', last_error: null }, event, { new_number: number })
    if (ok) c.new_number = number
    return ok
  }
  function several(found: { number: number }[]) {
    return stop('needs_attention', 'SEVERAL_FOUND', 'needs_attention', { numbers: found.map((f) => f.number) })
  }

  // Step 8: New was started by an earlier run and its answer never reached us.
  async function resumeWithoutNumber(): Promise<SendResult> {
    const wasDuplicate = c.last_error === 'DUPLICATE_REF'
    // Kept across read failures: it says that a resend is pointless.
    const readError = wasDuplicate ? 'DUPLICATE_REF' : 'RIVHIT_UNREACHABLE'
    const p = c.new_payload
    if (!p || !c.expected || !c.order_marker || p.order !== c.order_marker || p.request_reference !== c.request_ref
      || Number(p.customer_id) !== Number(c.customer_id)) {
      return await stop('needs_attention', 'PROOF_MISMATCH', 'needs_attention')
    }
    const found = await findByMarker(deps, c, c.order_marker, wasDuplicate)
    if (!found) return await miss('unknown', 'needs_attention', readError, { step: 'search' })
    if (found.length > 1) return await several(found)
    if (found.length === 1) return (await saveNumber(found[0].number, 'new_found')) ? await verifyAndReplace() : lost()

    if (attempts >= MAX_ATTEMPTS) return await stop('needs_attention', c.last_error ?? 'NEW_TIMEOUT', 'needs_attention')
    if (wasDuplicate) return await miss('unknown', 'needs_attention', 'DUPLICATE_REF', { step: 'search' })
    if (!(await allowed(p.customer_id))) return await off('unknown')
    if (c.kind === 'correction') {
      const src = await readDoc(deps, c.source_number!)
      if (!src) return await miss('unknown', 'needs_attention', 'RIVHIT_UNREACHABLE', { step: 'source' })
      const problem = sourceProblem(c, src)
      if (problem) {
        await cacheDoc(deps, c.source_number!, src)
        return await stop('needs_attention', problem, 'needs_attention')
      }
      // Settings are read last: a call to Rivhit just passed since the check above.
      if (!(await allowed(p.customer_id))) return await off('unknown')
    }
    // new_started_at moves with every real send, so `resolve` can tell when "not found" is final.
    const startedAt = nowOf(deps).toISOString()
    if (!(await db.engineUpdate(id, token, { new_started_at: startedAt }, 'new_resent', { order_marker: c.order_marker }))) return lost()
    c.new_started_at = startedAt
    return await callNew(true)
  }

  /** Step 9: the new document as Rivhit has it now, exactly as approved (S5). Otherwise how this run ended. */
  async function readNew(): Promise<{ doc: Doc } | { ended: SendResult }> {
    const number = c.new_number!
    const doc = await readDoc(deps, number)
    if (!doc) return { ended: await miss('created', 'needs_attention', 'RIVHIT_UNREACHABLE', { step: 'new' }) }
    if (!c.expected) return { ended: await stop('needs_attention', 'PROOF_MISMATCH', 'needs_attention') }
    const diffs = compareDoc(c.expected, doc.details)
    if (doc.cancelled) diffs.push({ field: 'is_cancelled', expected: 'false', actual: 'true' })
    if (doc.closed) diffs.push({ field: 'is_closed', expected: 'false', actual: 'true' })
    if (c.kind === 'correction' && number === c.source_number) diffs.push({ field: 'document_number', expected: 'new', actual: 'source' })
    if (diffs.length === 0) return { doc }
    await cacheDoc(deps, number, doc)
    // What a person has to do depends on whether the old quote is still there.
    const src = c.kind === 'correction' ? await readDoc(deps, c.source_number!) : null
    if (src) await cacheDoc(deps, c.source_number!, src)
    return {
      ended: await stop('needs_attention', src?.cancelled ? 'NEW_CHANGED' : 'COMPARE_DIFF', 'compare_diff',
        { new_number: number, count: diffs.length, diffs: diffs.slice(0, 20) }),
    }
  }

  // Steps 9-11: the number is known.
  async function verifyAndReplace(): Promise<SendResult> {
    const number = c.new_number!
    const fresh = await readNew()
    if ('ended' in fresh) return fresh.ended
    if (c.kind === 'new') return await finish(fresh.doc, null)

    // Step 10: only now may the source go.
    const sourceNumber = c.source_number!
    const lookedAt = nowOf(deps).getTime()
    const src = await readDoc(deps, sourceNumber)
    if (!src) return await miss('created', 'needs_attention', 'RIVHIT_UNREACHABLE', { step: 'source' })
    if (src.cancelled && c.cancel_started_at) return await finishReplaced(src)
    // L3: the last Cancel may still land, and a second one would make a second reversal. Waiting is not a failed try.
    if (cancelPending(c, lookedAt)) return await stop('created', 'CANCEL_WAIT', 'cancel_wait', { source_number: sourceNumber })
    const problem = sourceProblem(c, src)
    if (problem) {
      await cacheDoc(deps, sourceNumber, src)
      return await stop('needs_attention', problem, 'needs_attention', { new_number: number })
    }
    if (!(await allowed(src.details.customer_id))) return await off('created')

    const cancelRef = c.cancel_ref ?? uuidOf(deps)
    const cancelAt = nowOf(deps)
    if (!(await db.engineUpdate(id, token, { cancel_ref: cancelRef, cancel_started_at: cancelAt.toISOString() }, 'cancel_started', { source_number: sourceNumber }))) return lost()
    if (tooLate()) return await miss('created', 'needs_attention', 'CANCEL_FAILED', { step: 'cancel', answer: 'not_sent' })
    const r = await rivhit.documentCancel(sourceNumber, deps.paper?.cancelNote(number) ?? `הוחלפה בהצעה ${number}`, cancelRef)
    // Whatever Cancel answered, only the document itself says whether it worked.
    const after = await readDoc(deps, sourceNumber)
    if (after?.cancelled) return await finishReplaced(after)
    const why = r.kind === 'refused' ? `CANCEL_REFUSED:${r.message}` : after ? 'CANCEL_FAILED' : 'RIVHIT_UNREACHABLE'
    return await miss('created', 'needs_attention', why, { step: 'cancel', answer: r.kind })
  }

  /**
   * Step 11 of a correction. The old quote is gone, so the new one must be right
   * NOW. We read it before the Cancel, and with a slow Rivhit that is minutes
   * ago: someone may have cancelled or changed it since.
   */
  async function finishReplaced(src: Doc): Promise<SendResult> {
    const again = await readNew()
    if ('ended' in again) return again.ended
    await tellWhatWasLost(deps, c, src, again.doc)
    return await finish(again.doc, src)
  }

  async function finish(doc: Doc, src: Doc | null): Promise<SendResult> {
    const ok = await db.finishCorrection({
      id, token, newDetails: doc.details, newHash: doc.hash,
      sourceDetails: src?.details ?? null, sourceHash: src?.hash ?? null, expected: null, note: null,
    })
    return ok ? { id, status: 'done', error: null, new_number: c.new_number } : lost()
  }
}

/** The cron runner. One correction at a time; an error in one does not stop the others. A silent Rivhit does: they wait anyway. */
export async function runDue(deps: Deps, opts: { deadline: number; reserveMs?: number }): Promise<{ results: SendResult[]; left: number; down?: boolean }> {
  const ids = await deps.db.due()
  const results: SendResult[] = []
  // Before anything is claimed: in a long outage nothing is written, every two minutes, for days.
  if (ids.length > 0 && !deps.envOff && (await isSilent(deps).catch(() => false))) return { results, left: ids.length, down: true }
  // Do not start one that may be cut in the middle. Resuming is safe, only slow (10 minutes).
  const reserve = opts.reserveMs ?? 40_000
  let i = 0
  for (; i < ids.length; i++) {
    if (nowOf(deps).getTime() + reserve > opts.deadline) break
    try {
      const r = await sendCorrection(deps, ids[i])
      results.push(r)
      if (r.down) return { results, left: ids.length - i, down: true }
    } catch {
      results.push({ id: ids[i], status: null, error: 'INTERNAL', new_number: null })
    }
  }
  return { results, left: ids.length - i }
}

// ---------------------------------------------------------------------------
// resolve: a person fixed it by hand in Rivhit. Reads Rivhit, never writes to it.
// ---------------------------------------------------------------------------

export type ResolveOutcome = 'keep_new' | 'keep_old' | 'none'
export interface ResolveArgs {
  id: string
  outcome: ResolveOutcome
  note: string
  expectedVersion: number
  actor: { id: string; name: string | null }
  /** The person searched Rivhit himself: the quote that -107 speaks of is not there. */
  searched?: boolean
}
export type ResolveResult =
  | { ok: true; id: string; status: 'done' | 'cancelled'; new_number: number | null }
  | {
    ok: false
    /** QUOTE_* code, with `:<value>` where the contract has one. */
    error: string
    /** Plain Hebrew instruction (QUOTE_RESOLVE_MISMATCH only). */
    message?: string
    source?: { number: number; live: boolean } | null
    new?: { number: number; live: boolean } | null
    /** Ask the person to confirm that he searched, and call again with `searched: true`. */
    confirm?: 'searched'
  }

export async function resolveCorrection(deps: Deps, a: ResolveArgs): Promise<ResolveResult> {
  const { db } = deps
  const bad = (error: string): ResolveResult => ({ ok: false, error })
  const note = normText(a.note)
  if (!note || note.length > MAX_COMMENTS) return bad('QUOTE_BAD_INPUT:note')
  const seen = await db.getCorrection(a.id)
  if (!seen) return bad('QUOTE_NOT_FOUND')
  const outcomes: ResolveOutcome[] = seen.kind === 'correction' ? ['keep_new', 'keep_old', 'none'] : ['keep_new', 'none']
  if (!outcomes.includes(a.outcome)) return bad('QUOTE_BAD_INPUT:outcome')
  if (seen.version !== a.expectedVersion) return bad(`QUOTE_CONFLICT:${seen.version}`)
  if (seen.status === 'sending') return bad('QUOTE_SENDING')
  if (!['unknown', 'created', 'needs_attention'].includes(seen.status)) return bad(`QUOTE_BAD_STATUS:${seen.status}`)

  const token = uuidOf(deps)
  const c = await db.claim(a.id, token, 'resolve')
  if (!c) return bad('QUOTE_SENDING')
  const by = { by: a.actor.id, by_name: a.actor.name, outcome: a.outcome }
  const release = async (error: string, rest: Partial<Extract<ResolveResult, { ok: false }>> = {}, patch: EnginePatch = {}): Promise<ResolveResult> => {
    const ok = await db.engineUpdate(a.id, token, { ...patch, claim_token: null }, 'resolve_refused', { ...by, code: error })
    return ok ? { ok: false, error, ...rest } : bad('QUOTE_SENDING')
  }
  // An engine run may have finished between the read and the claim.
  if (c.status !== seen.status || c.new_number !== seen.new_number || c.request_ref !== seen.request_ref || c.attempts !== seen.attempts) {
    return await release(`QUOTE_CONFLICT:${c.version + 1}`)
  }

  let extraLive: number[] = []
  if (!c.new_number) {
    const found = c.order_marker ? await findByMarker(deps, c, c.order_marker, true) : []
    if (!found) return await release('QUOTE_RIVHIT_ERROR')
    const live = found.filter((f) => !f.cancelled)
    const pick = live[0] ?? found[found.length - 1]
    // Several documents: a person can cancel all but one in Rivhit. Until then nothing is saved.
    if (live.length > 1) extraLive = live.map((f) => f.number)
    else if (pick) {
      const patch: EnginePatch = { new_number: pick.number, ...(c.status === 'unknown' ? { status: 'created' as const } : {}) }
      if (!(await db.engineUpdate(a.id, token, patch, 'new_found', { new_number: pick.number }))) return bad('QUOTE_SENDING')
      c.new_number = pick.number
    }
  }
  const lookedAt = nowOf(deps).getTime()
  const src = c.kind === 'correction' ? await readDoc(deps, c.source_number!) : null
  const doc = c.new_number ? await readDoc(deps, c.new_number) : null
  if ((c.kind === 'correction' && !src) || (c.new_number && !doc)) return await release('QUOTE_RIVHIT_ERROR')

  const source = src ? { number: c.source_number!, live: !src.cancelled } : null
  const fresh = doc ? { number: c.new_number!, live: !doc.cancelled } : null
  const mismatch = (message: string) => release('QUOTE_RESOLVE_MISMATCH', { message, source, new: fresh })
  /**
   * The person now goes to Rivhit and cancels one of the quotes. The cron must not
   * cancel the other one in the same minutes, so the row waits for the person.
   */
  const doItFirst = (message: string) => (['unknown', 'created'].includes(c.status)
    ? release('QUOTE_RESOLVE_MISMATCH', { message: `${message}. עד אז המערכת לא ממשיכה לבד`, source, new: fresh }, { status: 'needs_attention' })
    : mismatch(message))
  const cancelFirst = (n: number | string) => doItFirst(`יש לבטל ברווחית את הצעה ${n} ואז לסמן שטופל`)

  if (extraLive.length > 0) {
    return await doItFirst(`נמצאו ברווחית כמה הצעות מהתיקון הזה: ${extraLive.join(', ')}. יש להשאיר לכל היותר אחת, לבטל את השאר ואז לסמן שטופל`)
  }

  // L3: our own Cancel may still land, so "the old quote is open" may be untrue a moment later.
  if (src && !src.cancelled && cancelPending(c, lookedAt)) {
    return await mismatch(`המערכת ביקשה מרווחית לבטל את הצעה ${c.source_number}, ועוד לא ברור אם היא בוטלה. יש לחכות 2 דקות ולנסות שוב`)
  }
  if (src?.cancelled && doc?.cancelled && a.outcome !== 'none') {
    return await mismatch('שתי ההצעות מבוטלות ברווחית, ולכן אף אחת מהן לא יכולה להישאר')
  }
  // Cancelled by our own later correction: then the quote that replaced it is the live one, and "the old one stays" makes two.
  if (doc?.cancelled && src && !src.cancelled) {
    let last = c.new_number!
    for (let i = 0; i < 20; i++) {
      const next = await db.replacedBy(last)
      if (!next) break
      last = next
    }
    const heir = last === c.new_number ? null : await readDoc(deps, last)
    if (last !== c.new_number && !heir) return await release('QUOTE_RIVHIT_ERROR')
    if (heir && !heir.cancelled) {
      return await doItFirst(`ההצעה החדשה ${c.new_number} כבר הוחלפה בהצעה ${last}, והיא פתוחה. יש לבטל ברווחית את הצעה ${c.source_number}, ואז לבחור "אף אחת לא נשארת"`)
    }
  }

  if (a.outcome === 'keep_new') {
    if (!doc) return await mismatch('לא נמצאה הצעה חדשה ברווחית')
    if (doc.cancelled) return await mismatch(`ההצעה החדשה ${c.new_number} מבוטלת ברווחית`)
    if (Number(doc.details.customer_id) !== Number(c.customer_id) || c.new_number === c.source_number) {
      return await mismatch(`הצעה ${c.new_number} אינה של הלקוח הזה`)
    }
    if (src && !src.cancelled) return await cancelFirst(c.source_number!)
    // quotes_finish_correction does not know who asked, so that is logged here.
    if (!(await db.engineUpdate(a.id, token, { resolve_note: note }, 'resolved', { ...by, note }))) return bad('QUOTE_SENDING')
    if (src) await tellWhatWasLost(deps, c, src, doc)
    const ok = await db.finishCorrection({
      id: a.id, token, newDetails: doc.details, newHash: doc.hash,
      sourceDetails: src?.details ?? null, sourceHash: src?.hash ?? null, expected: expectedFromDetails(doc.details), note,
    })
    return ok ? { ok: true, id: a.id, status: 'done', new_number: c.new_number } : bad('QUOTE_SENDING')
  }

  if (a.outcome === 'none' && src && !src.cancelled) return await cancelFirst(c.source_number!)
  if (a.outcome === 'keep_old' && src?.cancelled) return await mismatch(`הצעה ${c.source_number} מבוטלת ברווחית, ולכן אי אפשר להשאיר אותה`)
  if (doc && !doc.cancelled) return await cancelFirst(c.new_number!)
  if (!doc && !(nowOf(deps).getTime() - Date.parse(c.new_started_at ?? '') > NEW_SETTLE_MS)) {
    return await mismatch('השליחה האחרונה הייתה לפני פחות מ-10 דקות. יש לחכות 10 דקות ולנסות שוב')
  }
  // -107 means that Rivhit did make it. If someone cleared its order number, only a person can find it.
  if (!doc && c.last_error === 'DUPLICATE_REF' && a.searched !== true) {
    return await release('QUOTE_RESOLVE_MISMATCH', {
      message: `רווחית אומרת שההצעה החדשה כן נוצרה, אבל לא מצאנו אותה. חפשו ברווחית הצעה מ-${israelDate(new Date(c.new_started_at!))} בסכום ${Number(c.total_nis ?? 0)} ש״ח, גם אצל לקוחות אחרים. אם היא קיימת, בטלו אותה שם`,
      source, new: null, confirm: 'searched',
    })
  }
  const ok = await db.engineUpdate(a.id, token, {
    status: 'cancelled', resolve_note: note, finished_at: nowOf(deps).toISOString(), claim_token: null,
  }, 'resolved', { ...by, note })
  return ok ? { ok: true, id: a.id, status: 'cancelled', new_number: c.new_number } : bad('QUOTE_SENDING')
}

// ---------------------------------------------------------------------------
// Reading quotes for the screens, list sync, nightly audit
// ---------------------------------------------------------------------------

export type FetchResult =
  | { ok: true; details: RivhitDetails; hash: string; dropped_marks: unknown[] }
  | { ok: false; error: 'QUOTE_NOT_FOUND' | 'QUOTE_RIVHIT_ERROR' }

/** true = Rivhit lists no quote with this number; null = could not tell. */
async function isMissing(deps: Deps, number: number): Promise<boolean | null> {
  const r = await deps.rivhit.documentList({ number, fromDate: '01/01/2000', toDate: israelDate(nowOf(deps), 366) })
  if (r.kind !== 'ok' || !Array.isArray(r.data)) return null
  return !r.data.some((x) => Number(x.document_type) === QUOTE_DOC_TYPE && parseDocNumber(x.document_number) === number)
}

/** Live Details into the cache. The caller has already checked permission and the live slot. */
export async function fetchDetails(deps: Deps, number: number): Promise<FetchResult> {
  const r = await deps.rivhit.documentDetails(number)
  const doc = r.kind === 'ok' ? await toDoc(r.data, number) : null
  if (!doc) {
    // A refusal can also mean a bad token, so "not found" is confirmed by the list.
    const gone = r.kind === 'refused' && (await isMissing(deps, number)) === true
    return { ok: false, error: gone ? 'QUOTE_NOT_FOUND' : 'QUOTE_RIVHIT_ERROR' }
  }
  const { dropped_marks } = await deps.db.storeDetails(number, doc.details, doc.hash)
  return { ok: true, details: doc.details, hash: doc.hash, dropped_marks }
}

/** The last 14 days, or every month since 2025-01-01. */
export function listWindows(now: Date, full: boolean): ListQuery[] {
  if (!full) return [{ fromDate: israelDate(now, -14), toDate: israelDate(now, 1) }]
  const out: ListQuery[] = []
  const [, m, y] = israelDate(now, 1).split('/').map(Number)
  for (let i = 0; 2025 * 12 + i <= y * 12 + (m - 1); i++) {
    out.push({ fromDate: dmy(new Date(Date.UTC(2025, i, 1))), toDate: dmy(new Date(Date.UTC(2025, i + 1, 0))) })
  }
  return out
}

export async function syncList(deps: Deps, opts: { full?: boolean; deadline?: number } = {}): Promise<{ ok: boolean; windows: number; failed: number; rows: number }> {
  // Newest first: if time runs out, the months people use are done.
  const windows = listWindows(nowOf(deps), opts.full === true).reverse()
  let failed = 0
  let rows = 0
  for (const w of windows) {
    if (opts.deadline && nowOf(deps).getTime() > opts.deadline) { failed++; continue }
    const r = await deps.rivhit.documentList(w)
    if (r.kind !== 'ok' || !Array.isArray(r.data)) { failed++; continue }
    const quotes = r.data.filter((x) => Number(x.document_type) === QUOTE_DOC_TYPE && parseDocNumber(x.document_number))
    for (let i = 0; i < quotes.length; i += 500) await deps.db.upsertList(quotes.slice(i, i + 500))
    rows += quotes.length
  }
  return { ok: failed === 0, windows: windows.length, failed, rows }
}

/**
 * Nightly: are our finished corrections still true in Rivhit? Raises alerts,
 * never repairs. The rate limit is kept by the adapter's spacing between calls.
 */
export async function audit(deps: Deps, opts: { deadline: number }): Promise<{ checked: number; alerts: number; unread: number; left: number }> {
  const now = nowOf(deps)
  const rows = await deps.db.auditRows(new Date(now.getTime() - 90 * 86_400_000).toISOString())
  let checked = 0
  let alerts = 0
  let unread = 0
  let failuresInARow = 0
  const alert = async (row: AuditRow, n: number, kind: AlertKind, message: string, detail: Record<string, unknown>) => {
    alerts++
    await deps.db.raiseAlert(row.id, n, kind, message, detail)
  }
  let i = 0
  for (; i < rows.length; i++) {
    if (nowOf(deps).getTime() > opts.deadline || failuresInARow >= 3) break
    const row = rows[i]
    let complete = true
    const look = async (number: number): Promise<Doc | null> => {
      const doc = await readDoc(deps, number)
      if (doc) return doc
      if ((await isMissing(deps, number)) === true) await alert(row, number, 'missing', `הצעה ${number} לא נמצאה ברווחית`, { hash: `missing:${number}` })
      else complete = false
      return null
    }
    if (!row.new_replaced) {
      const doc = await look(row.new_number)
      if (doc) {
        const diffs = compareDoc(row.expected, doc.details)
        if (doc.cancelled) await alert(row, row.new_number, 'changed_in_rivhit', `הצעה ${row.new_number} בוטלה ברווחית`, { hash: `${doc.hash}:cancelled` })
        else if (diffs.length > 0) {
          await alert(row, row.new_number, 'changed_in_rivhit', `הצעה ${row.new_number} השתנתה ברווחית`, { hash: doc.hash, count: diffs.length, diffs: diffs.slice(0, 20) })
        }
      }
    }
    if (row.source_number) {
      const src = await look(row.source_number)
      if (src && !src.cancelled) {
        await alert(row, row.source_number, 'source_not_cancelled', `הצעה ${row.source_number} פתוחה ברווחית למרות שהוחלפה בהצעה ${row.new_number}`, { hash: src.hash })
      }
    }
    if (complete) {
      failuresInARow = 0
      checked++
      await deps.db.markAudited(row.id, nowOf(deps).toISOString())
    } else {
      failuresInARow++
      unread++
    }
  }
  return { checked, alerts, unread, left: rows.length - i }
}
