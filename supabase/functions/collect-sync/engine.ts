// collect-sync/engine.ts — debts, invoices, receipts and the yearly report, from Rivhit into our tables.
//
//   C1  Only questions. The reader knows no method that writes.
//   C2  An answer is stored whole or not at all. One row that we do not understand, and the whole answer is refused,
//       with the name of the field ("SHAPE:Customer.OpenDocuments.due_date") and never with its value.
//   C3  A question without an answer changes nothing but the note that it failed. After two in a row the run ends:
//       Rivhit is down, and the next run goes on where this one stopped.
//   C4  Whether fewer documents than before are believed is decided in the database (HELD), and by a manager.
//
// What is documented and what is assumed about every field: docs/collect/CONTRACT.md.
// Pure logic: Rivhit and the database are injected. landing/tests/collect.test.mjs runs this file in node.

import type { RivhitResult } from '../quotes/engine.ts'
import { NO_DATA, type Reader } from './reader.ts'

type Row = Record<string, unknown>
export interface Work {
  enabled: boolean; types: boolean; debts: boolean; balances: boolean; pnl: boolean; year: number
  /** First days of months, newest first. */
  docs: string[]; receipts: string[]; lines: number; /** More than 0: the lines of a quote are missing. */ quotes?: number; known: { type: number; role: string }[]
}
export interface Db {
  work(person: boolean): Promise<Work>
  begin(): Promise<boolean>
  end(): Promise<void>
  fail(part: string, code: string): Promise<void>
  types(rows: Row[]): Promise<string>
  open(rows: Row[], accept: boolean): Promise<string>
  balances(rows: Row[]): Promise<string>
  docs(month: string, rows: Row[]): Promise<string>
  receipts(month: string, rows: Row[]): Promise<string>
  waiting(limit: number): Promise<{ doc_type: number; doc_number: number; amount: number | string }[]>
  lines(type: number, number: number, rows: Row[], error: string | null): Promise<string>
  pnl(year: number, rows: Row[]): Promise<string>
  /** Numbers of quotes whose lines are missing, newest first. */
  quotesWaiting(limit: number): Promise<number[]>
  quoteFailed(number: number, code: string): Promise<void>
  /** Whole copies of the documents (rivhit_copies). `details` null = it could not be read, with the reason. */
  copiesWaiting?(limit: number): Promise<{ doc_type: number; doc_number: number }[]>
  keep?(type: number, number: number, details: unknown, error: string | null): Promise<void>
  probe(method: string, outcome: string, fields: Row): Promise<void>
}
export interface Deps { read: Reader; db: Db; now?: () => number; /** quotes.ts: "ok", "down", or what was wrong. */ copyQuote?: (number: number) => Promise<string> }
export interface Report { outcome: 'ok' | 'off' | 'busy' | 'down' | 'later'; done: string[]; failed: Record<string, string>; lines: number; quotes: number; copies?: number }

/** An answer in a shape that we do not know. `at` is the name of a field, never what stood in it. */
export class Shape extends Error {
  at: string
  constructor(at: string) { super(`SHAPE:${at}`); this.name = 'Shape'; this.at = at }
}

// ------------------------------------------------------------ reading fields --
const int = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^-?\d+$/.test(v.trim()) ? Number(v) : NaN
  return Number.isInteger(n) && Math.abs(n) <= 2_147_483_647 ? n : null
}
const money = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : NaN
  return Number.isFinite(n) && Math.abs(n) < 1e9 ? n : null
}
const flag = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null)
/** "31/12/2026", also with a time after it, to "2026-12-31". */
export function isoDay(v: unknown): string | null {
  const m = typeof v === 'string' ? /^(\d{1,2})\/(\d{1,2})\/(\d{4})( \d{1,2}:\d{2}(:\d{2})?)?$/.exec(v.trim()) : null
  if (!m) return null
  const d = new Date(Date.UTC(+m[3], +m[2] - 1, +m[1]))
  return d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[1] && +m[3] >= 1990 && +m[3] <= 2100 ? d.toISOString().slice(0, 10) : null
}
const text = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, 300) : typeof v === 'number' ? String(v) : '')
const round = (n: number) => Math.round((n + Math.sign(n) * 1e-9) * 100) / 100

/** One field of one row. `must`: without it the whole answer is refused. */
function need<T>(method: string, r: Row, field: string, as: (v: unknown) => T | null): T {
  const v = as(r[field])
  if (v === null) throw new Shape(`${method}.${field}`)
  return v
}
/** The list inside an answer: under its name, or (Document.List in the documentation) the answer itself. */
export function rowsOf(method: string, data: unknown, name: string): Row[] {
  const list = Array.isArray(data) ? data : (data as Row | null)?.[name]
  if (!Array.isArray(list)) throw new Shape(`${method}.${name}`)
  for (const r of list) if (!r || typeof r !== 'object' || Array.isArray(r)) throw new Shape(`${method}.${name}[]`)
  return list as Row[]
}

// ------------------------------------------------------------- one per method --
export function parseTypes(data: unknown): Row[] {
  const m = 'Document.TypeList'
  return rowsOf(m, data, 'document_type_list').map((r) => {
    const name = text(r.document_name)
    if (!name) throw new Shape(`${m}.document_name`)
    return { type: need(m, r, 'document_type', int), name, accounting: need(m, r, 'is_accounting', flag) }
  })
}

/**
 * "balance" is described as "Customer Balance", and the example shows what is left of the document. Its total and what
 * was paid are there too, so the meaning is proven on every reading: where the three do not fit, it is not that.
 */
export function parseOpen(data: unknown): Row[] {
  const m = 'Customer.OpenDocuments'
  let odd = 0
  const rows = rowsOf(m, data, 'open_documents').map((r) => {
    const total = need(m, r, 'total_amount', money), paid = need(m, r, 'paid_amount', money), balance = need(m, r, 'balance', money)
    if (Math.abs(total - paid - balance) > 0.02 && Math.abs(Math.abs(total) - Math.abs(paid) - Math.abs(balance)) > 0.02) odd++
    // A document without a due date is a debt all the same. A due date that cannot be read is a shape that we do not know.
    const due = r.due_date === null || r.due_date === undefined || r.due_date === '' ? null : need(m, r, 'due_date', isoDay)
    return {
      type: need(m, r, 'document_type', int), number: need(m, r, 'document_number', int), receipt: r.is_receipt === true, customer: need(m, r, 'customer_id', int), name: text(r.customer_name),
      issued: need(m, r, 'issue_date', isoDay), due, total: round(total), paid: round(paid), balance: round(balance),
    }
  })
  if (odd > rows.length * 0.05) throw new Shape(`${m}.balance<>total-paid`)
  return rows.filter((r) => r.balance !== 0)
}

/** Suppliers (kind 20) and agents (60) come too: the database has to know whose open documents are no debt to us. */
export function parseBalances(data: unknown): Row[] {
  const m = 'Customer.List'
  const all = new Map<number, Row>()
  for (const r of rowsOf(m, data, 'customer_list')) {
    const customer = need(m, r, 'customer_id', int)
    all.set(customer, { customer, balance: round(need(m, r, 'balance', money)), kind: int(r.customer_type) })
  }
  return [...all.values()]
}

export function parseDocs(data: unknown, month: string): Row[] {
  const m = 'Document.List'
  const rows = rowsOf(m, data, 'document_list').map((r) => ({
    type: need(m, r, 'document_type', int), number: need(m, r, 'document_number', int), customer: need(m, r, 'customer_id', int), name: text(r.customer_name),
    date: need(m, r, 'document_date', isoDay), amount: round(need(m, r, 'amount', money)), cancelled: need(m, r, 'is_cancelled', flag),
  }))
  return once(m, inMonth(m, rows, month))
}
export function parseReceipts(data: unknown, month: string): Row[] {
  const m = 'Receipt.List'
  const rows = rowsOf(m, data, 'receipt_list').map((r) => ({
    type: need(m, r, 'receipt_type', int), number: need(m, r, 'receipt_number', int), customer: need(m, r, 'customer_id', int), name: text(r.customer_name),
    date: need(m, r, 'receipt_date', isoDay), amount: round(need(m, r, 'amount', money)), cancelled: need(m, r, 'is_cancelled', flag),
  }))
  return once(m, inMonth(m, rows, month))
}
/** A row of another month means that Rivhit did not take our dates, and then nobody knows what the answer is of. */
function inMonth<T extends { date: string }>(method: string, rows: T[], month: string): T[] {
  for (const r of rows) if (r.date.slice(0, 7) !== month.slice(0, 7)) throw new Shape(`${method}: another month`)
  return rows
}
function once<T extends { type: number; number: number }>(method: string, rows: T[]): T[] {
  if (new Set(rows.map((r) => `${r.type}/${r.number}`)).size !== rows.length) throw new Shape(`${method}: a number twice`)
  return rows
}

/**
 * The lines of an invoice, with the price that the customer really paid for one unit. Prices on an invoice may be
 * without VAT, and the whole document may have a discount: both are in the relation between its total and the sum of
 * its lines, so no field has to be believed for that.
 */
export function parseLines(data: unknown, amount: number): Row[] {
  const m = 'Document.Details'
  const doc = data as Row | null
  if (!doc || typeof doc !== 'object') throw new Shape(m)
  const total = need(m, doc, 'document_total', money)
  if (Math.abs(total - amount) > 0.02) throw new Shape(`${m}.document_total<>amount`)
  const rows = rowsOf(m, doc.items, 'items').map((r, i) => ({
    line: int(r.line) ?? i + 1, item: need(m, r, 'item_id', int), sku: text(r.catalog_number), name: text(r.description), quantity: need(m, r, 'quantity', money), sum: need(m, r, 'total_line', money),
    one: need(m, r, 'price_nis', money),
  }))
  if (new Set(rows.map((r) => r.line)).size !== rows.length) rows.forEach((r, i) => { r.line = i + 1 })
  const sum = rows.reduce((s, r) => s + r.sum, 0)
  const share = Math.abs(sum) < 0.005 ? 1 : total / sum
  if (share < 0.3 || share > 1.3) throw new Shape(`${m}.total_line<>document_total`)
  return rows.map((r) => ({ line: r.line, item: r.item, sku: r.sku, name: r.name, quantity: r.quantity, price: round(r.quantity ? (r.sum * share) / r.quantity : r.one * share), total: round(r.sum * share) }))
}

export function parsePnl(data: unknown): Row[] {
  const m = 'Accounting.PnLReport'
  const all = new Map<string, Row & { balance: number }>()
  for (const r of rowsOf(m, data, 'pnl_report')) {
    const code = need(m, r, 'pnl_code', int), account = need(m, r, 'account_id', int), balance = need(m, r, 'balance', money)
    const was = all.get(`${code}/${account}`)
    all.set(`${code}/${account}`, { code, account, name: text(r.account_name), group: text(r.pnl_name), balance: round((was?.balance ?? 0) + balance) })
  }
  return [...all.values()]
}

// ------------------------------------------------------------------- a run --
/** "2026-02-01" to the first and last day as Rivhit takes them. */
export function monthRange(month: string): { from_date: string; to_date: string } {
  const [y, m] = month.split('-').map(Number)
  const two = (n: number) => String(n).padStart(2, '0')
  return { from_date: `01/${two(m)}/${y}`, to_date: `${two(new Date(Date.UTC(y, m, 0)).getUTCDate())}/${two(m)}/${y}` }
}
const codeOf = (r: Exclude<RivhitResult<unknown>, { kind: 'ok' }>): string =>
  r.kind === 'refused' ? `REFUSED:${r.code}` : r.kind === 'duplicate' ? 'REFUSED:-107' : r.why === 'http' ? r.message.replace(' ', ':') : r.why.toUpperCase()

const DETAILS_AT_ONCE = 50
/** Rivhit is not there: no answer, or a general error of its own. Nothing that was asked about is to blame. */
const quiet = (r: { kind: string; sick?: boolean }) => r.kind === 'unsure' || (r.kind === 'refused' && r.sick === true)

/** The newest quotes are what people work on today: so many come before the old invoices. */
const QUOTES_FIRST = 30

/** Everything that is open. Left out, "until" is today, and it is not documented whether that cuts off what falls due later. */
export const openQuestion = (year: number) => ({ accounting_only: true, until_date: `31/12/${year + 2}` })

/** `person`: a manager waits for it, so only what changes from hour to hour. `accept`: he believes what was held. */
export async function sync(d: Deps, o: { deadline: number; person?: boolean; accept?: boolean }): Promise<Report> {
  const now = d.now ?? (() => Date.now())
  const rep: Report = { outcome: 'ok', done: [], failed: {}, lines: 0, quotes: 0 }
  let work = await d.db.work(o.person === true)
  if (!work.enabled) return { ...rep, outcome: 'off' }
  if (!(await d.db.begin())) return { ...rep, outcome: 'busy' }
  let silent = 0
  /** null = there is no answer to work with; it is written down already. */
  async function ask(part: string, method: Parameters<Reader>[0], body: Row, empty: unknown): Promise<{ data: unknown } | null> {
    const r = await d.read(method, body)
    if (r.kind === 'ok') { silent = 0; return { data: r.data } }
    if (r.kind === 'refused' && r.code === NO_DATA) { silent = 0; return { data: empty } }
    silent = quiet(r) ? silent + 1 : 0
    await failed(part, codeOf(r))
    return null
  }
  async function failed(part: string, code: string) { rep.failed[part] = code; await d.db.fail(part, code) }
  const stop = () => silent >= 2 || now() > o.deadline
  /** The lines of quotes, up to `most`. A quote that cannot be read loses its turn, Rivhit that is down does not cost it. */
  async function quotes(most: number) {
    if (!d.copyQuote || !work.quotes || o.person) return
    for (let left = most; left > 0 && !stop();) {
      const wait = await d.db.quotesWaiting(Math.min(left, DETAILS_AT_ONCE))
      if (wait.length === 0) return
      for (const number of wait) {
        if (stop()) return
        const said = await d.copyQuote(number)
        silent = said === 'down' ? silent + 1 : 0
        if (said === 'ok') { rep.quotes++; left-- }
        else if (said !== 'down') { rep.failed.quotes = said; left--; await d.db.quoteFailed(number, said) }
      }
    }
  }
  /** Reads, understands, stores. Anything that does not fit is written down with its name. */
  async function step(part: string, method: Parameters<Reader>[0], body: Row, empty: unknown, store: (data: unknown) => Promise<string>): Promise<boolean> {
    const a = await ask(part, method, body, empty)
    if (!a) return false
    let said: string
    try { said = await store(a.data) } catch (e) {
      if (!(e instanceof Shape)) throw e
      await failed(part, e.message)
      return false
    }
    if (said === 'ok') { rep.done.push(part); return true }
    rep.failed[part] = said // the database has written it down itself
    return false
  }
  try {
    if (work.types || work.known.length === 0) {
      await step('types', 'Document.TypeList', {}, null, (x) => d.db.types(parseTypes(x)))
      work = { ...work, known: (await d.db.work(o.person === true)).known }
    }
    // Without the types nobody knows what an invoice is.
    if (work.known.length > 0) {
      if (!stop() && (work.debts || o.accept)) await step('debts', 'Customer.OpenDocuments', openQuestion(work.year), { open_documents: [] }, (x) => d.db.open(parseOpen(x), o.accept === true))
      if (!stop() && work.balances) await step('balances', 'Customer.List', {}, null, (x) => d.db.balances(parseBalances(x)))
      const books = work.known.filter((t) => t.role !== 'other').map((t) => t.type)
      const known = new Set(work.known.map((t) => t.type))
      const newest = (months: string[]) => (o.person ? months.slice(0, 1) : months)
      if (books.length > 0) for (const month of newest(work.docs)) {
        if (stop()) break
        await step('docs', 'Document.List', { from_document_type: Math.min(...books), to_document_type: Math.max(...books), ...monthRange(month) }, [], (x) => d.db.docs(month, parseDocs(x, month)))
      }
      for (const month of newest(work.receipts)) {
        if (stop()) break
        await step('receipts', 'Receipt.List', monthRange(month), { receipt_list: [] }, (x) => d.db.receipts(month, parseReceipts(x, month)))
      }
      if (work.pnl && !o.person) for (const year of [work.year - 1, work.year]) {
        if (stop()) break
        await step('pnl', 'Accounting.PnLReport', { year, from_month: 1, to_month: 12 }, null, (x) => d.db.pnl(year, parsePnl(x)))
      }
      await quotes(QUOTES_FIRST)
      // The lines, one invoice after the other, until the time is over. The rest waits for the next run.
      while (!stop() && !o.person) {
        const wait = (await d.db.waiting(DETAILS_AT_ONCE)).filter((w) => known.has(w.doc_type))
        if (wait.length === 0) break
        for (const w of wait) {
          if (stop()) break
          const r = await d.read('Document.Details', { document_type: w.doc_type, document_number: w.doc_number })
          silent = quiet(r) ? silent + 1 : 0
          let error: string | null = null, rows: Row[] = []
          if (r.kind !== 'ok') error = codeOf(r)
          else try { rows = parseLines(r.data, Number(w.amount)) } catch (e) { if (!(e instanceof Shape)) throw e; error = e.message }
          // Rivhit is down: that is no fault of this invoice, and it does not lose its turn.
          if (quiet(r)) { await failed('lines', error!); continue }
          await d.db.lines(w.doc_type, w.doc_number, rows, error)
          if (r.kind === 'ok') await d.db.keep?.(w.doc_type, w.doc_number, r.data, null)
          if (error) rep.failed.lines = error; else rep.lines++
        }
      }
      await quotes(Infinity)
      // Last of all: whole copies of the documents, so that every one of them opens, prints and is corrected here on a day without Rivhit.
      while (!stop() && !o.person && d.db.copiesWaiting && d.db.keep) {
        const wait = await d.db.copiesWaiting(DETAILS_AT_ONCE)
        if (wait.length === 0) break
        for (const w of wait) {
          if (stop()) break
          const r = await d.read('Document.Details', { document_type: w.doc_type, document_number: w.doc_number })
          silent = quiet(r) ? silent + 1 : 0
          if (quiet(r)) continue
          await d.db.keep(w.doc_type, w.doc_number, r.kind === 'ok' ? r.data : null, r.kind === 'ok' ? null : codeOf(r))
          if (r.kind === 'ok') rep.copies = (rep.copies ?? 0) + 1
        }
      }
    }
  } finally { await d.db.end() }
  return { ...rep, outcome: silent >= 2 ? 'down' : now() > o.deadline ? 'later' : 'ok' }
}

// ------------------------------------------------------------------- probe --
/** The type of a value, never the value. */
export function typeName(v: unknown): string {
  if (v === null || v === undefined) return 'null'
  if (Array.isArray(v)) return 'list'
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'decimal'
  if (typeof v !== 'string') return typeof v
  const s = v.trim()
  if (s === '') return 'empty text'
  if (/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(s)) return 'text dd/mm/yyyy'
  if (/^\d{1,2}\/\d{1,2}\/\d{4} [\d:]+$/.test(s)) return 'text dd/mm/yyyy + time'
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return 'text yyyy-mm-dd'
  if (/^\/Date\(/.test(s)) return 'text /Date()/'
  if (/^-?\d+(\.\d+)?$/.test(s)) return 'text of a number'
  return 'text'
}
/** Every path in an answer with the types that stand there: {"open_documents[].due_date": ["text dd/mm/yyyy"]}. */
export function fieldsOf(data: unknown): Record<string, string[]> {
  const out: Record<string, Set<string>> = {}
  const add = (path: string, v: unknown) => { (out[path || '.'] ??= new Set()).add(typeName(v)) }
  const walk = (path: string, v: unknown, depth: number) => {
    add(path, v)
    if (depth > 5 || !v || typeof v !== 'object') return
    if (Array.isArray(v)) { for (const x of v.slice(0, 500)) walk(`${path}[]`, x, depth + 1); return }
    // A key is a name of a field only when it looks like one. Anything else could be a value.
    for (const [k, x] of Object.entries(v)) walk(`${path ? `${path}.` : ''}${/^[A-Za-z_][A-Za-z_0-9]{0,40}$/.test(k) ? k : '?'}`, x, depth + 1)
  }
  walk('', data, 0)
  return Object.fromEntries(Object.entries(out).map(([k, s]) => [k, [...s].sort()]).sort(([a], [b]) => (a < b ? -1 : 1)))
}

/** Asks once for each kind of answer and keeps only names and types, plus whether our own reading of it works. */
export async function probe(d: Deps, year: number, month: string): Promise<{ method: string; outcome: string; fields: Record<string, string[]> }[]> {
  const out: { method: string; outcome: string; fields: Record<string, string[]> }[] = []
  let silent = 0
  async function look(method: Parameters<Reader>[0], body: Row, understand: (x: unknown) => unknown): Promise<unknown> {
    if (silent >= 2) return null
    const r = await d.read(method, body)
    silent = r.kind === 'unsure' ? silent + 1 : 0
    let outcome = r.kind === 'ok' ? 'understood' : codeOf(r)
    const fields = r.kind === 'ok' ? fieldsOf(r.data) : {}
    let got: unknown = null
    if (r.kind === 'ok') try {
      got = understand(r.data)
      if (Array.isArray(got) && got.length === 0) outcome = 'empty'
    } catch (e) { outcome = e instanceof Shape ? e.message : 'SHAPE' }
    out.push({ method, outcome, fields })
    await d.db.probe(method, outcome, fields)
    return got
  }
  const types = (await look('Document.TypeList', {}, parseTypes)) as { type: number; accounting: boolean }[] | null
  const books = (types ?? []).filter((t) => t.accounting).map((t) => t.type)
  await look('Customer.OpenDocuments', openQuestion(year), parseOpen)
  const range = books.length ? { from_document_type: Math.min(...books), to_document_type: Math.max(...books) } : { from_document_type: 1, to_document_type: 1 }
  const docs = (await look('Document.List', { ...range, ...monthRange(month) }, (x) => parseDocs(x, month))) as { type: number; number: number; amount: number }[] | null
  for (const x of (docs ?? []).filter((y) => books.includes(y.type)).slice(0, 3)) await look('Document.Details', { document_type: x.type, document_number: x.number }, (y) => parseLines(y, x.amount))
  await look('Receipt.List', monthRange(month), (x) => parseReceipts(x, month))
  await look('Customer.List', {}, parseBalances)
  await look('Accounting.PnLReport', { year, from_month: 1, to_month: 12 }, parsePnl)
  return out
}
