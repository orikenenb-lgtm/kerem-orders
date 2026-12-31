// quotes/rivhit.ts — the live Rivhit adapter. The only file that knows URLs,
// HTTP and the token.
//
// fetch is injected so landing/tests/quotesEngine.test.mjs never touches the
// network. The token comes in from index.ts; it is never logged, never returned
// and is cut out of any message Rivhit sends back (S8).

import {
  type ListQuery, type Rivhit, type RivhitDetails, type RivhitListRow, type RivhitResult,
  QUOTE_DOC_TYPE, byteLength, canonicalJson,
} from './engine.ts'

export const RIVHIT_BASE = 'https://api.rivhit.co.il/online/RivhitOnlineAPI.svc'
/** Rivhit's documented limit per request. */
const MAX_REQUEST_BYTES = 64_000
const DUPLICATE_CODE = -107

export interface LiveOpts {
  token: string
  fetchImpl?: typeof fetch
  timeoutMs?: number
  /** Spacing between calls. 320 ms is about 187 a minute; the limit is 200. */
  minIntervalMs?: number
  sleep?: (ms: number) => Promise<void>
  nowMs?: () => number
  /** The type of the documents this adapter reads, lists and cancels. A price quote unless said otherwise. */
  docType?: number
}
/** documentCopy: Rivhit's own paper of a document that exists, a link to a PDF that says "copy". It makes no document. */
export type LiveRivhit = Rivhit & { documentCopy(number: number): Promise<RivhitResult<{ document_link?: string } | null>> }

/**
 * `refused` is a promise that nothing was made, and the engine lets people send
 * again after it. So it needs the full proof: HTTP 200, valid JSON and an error
 * code. Everything else is `unsure`. `clean` takes the token out of Rivhit's text,
 * before the text is cut: half a token would no longer be recognised.
 */
export function classify<T>(httpStatus: number, text: string, clean: (s: string) => string = (s) => s): RivhitResult<T> {
  if (httpStatus === 429) return { kind: 'unsure', why: 'rate_limited', message: 'HTTP 429' }
  let body: Record<string, unknown> | null = null
  try { body = JSON.parse(text) } catch { /* handled below */ }
  const readable = !!body && typeof body === 'object' && !Array.isArray(body)
  const raw = readable ? body!.error_code : undefined
  const code = typeof raw === 'number' || (typeof raw === 'string' && /^-?\d+$/.test(raw.trim())) ? Number(raw) : null
  const message = readable ? clean(String(body!.client_message || body!.debug_message || '')).slice(0, 300) : ''
  const debug = readable ? String(body!.debug_message ?? '') : ''
  if (code === DUPLICATE_CODE || /REQUEST_ALREADY_PROCESSED/i.test(debug)) return { kind: 'duplicate', message }
  if (httpStatus !== 200) return { kind: 'unsure', why: 'http', message: `HTTP ${httpStatus}` }
  if (code === null) return { kind: 'unsure', why: 'bad_json', message: 'unreadable answer' }
  if (code === 0) return { kind: 'ok', data: (body!.data ?? null) as T }
  if (/RATE.?LIMIT|TOO.?MANY.?REQUESTS/i.test(debug)) return { kind: 'unsure', why: 'rate_limited', message: 'rate limit' }
  // A reason has a number of its own (-24 : ITEM_NOT_EXISTS), also inside a 500. Without one it says only that something is wrong there.
  const sick = code >= 400 && code < 600 && !/^\s*-\d+\s*:/.test(debug)
  return { kind: 'refused', code, message: message || `קוד ${code}`, ...(sick ? { sick } : {}) }
}

export function liveRivhit(opts: LiveOpts): LiveRivhit {
  const type = opts.docType ?? QUOTE_DOC_TYPE
  const doFetch = opts.fetchImpl ?? fetch
  const timeoutMs = opts.timeoutMs ?? 20_000
  const minInterval = opts.minIntervalMs ?? 320
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const nowMs = opts.nowMs ?? (() => Date.now())
  const secret = new RegExp((opts.token || '\u0000').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi')
  const clean = (s: string) => s.replace(secret, '***')
  let nextAt = 0

  async function call<T>(method: string, body: object): Promise<RivhitResult<T>> {
    if (!opts.token) return { kind: 'unsure', why: 'not_sent', message: 'no token' }
    const text = canonicalJson({ ...body, api_token: opts.token })
    if (byteLength(text) > MAX_REQUEST_BYTES) return { kind: 'unsure', why: 'not_sent', message: 'request too large' }
    // The slot is taken before waiting, so parallel calls queue up instead of leaving together.
    const at = Math.max(nowMs(), nextAt)
    nextAt = at + minInterval
    if (at > nowMs()) await sleep(at - nowMs())

    const ac = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; ac.abort() }, timeoutMs)
    try {
      const res = await doFetch(`${RIVHIT_BASE}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        body: text,
        signal: ac.signal,
      })
      return classify<T>(res.status, await res.text(), clean)
    } catch (e) {
      const name = (e as { name?: string })?.name
      if (timedOut || name === 'AbortError' || name === 'TimeoutError') return { kind: 'unsure', why: 'timeout', message: `${method}: timeout` }
      // The error text is dropped: some runtimes put the request into it.
      return { kind: 'unsure', why: 'network', message: `${method}: ${name || 'fetch failed'}` }
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    documentCheck(body) {
      const copy: Record<string, unknown> = { ...body, check_only: true }
      delete copy.request_reference
      delete copy.prevent_duplicates
      return call('Document.New', copy)
    },
    documentNew(payload) {
      return call('Document.New', payload)
    },
    documentCancel(number, comments, requestRef) {
      return call('Document.Cancel', { document_type: type, document_number: number, comments, request_reference: requestRef })
    },
    documentDetails(number) {
      return call<RivhitDetails>('Document.Details', { document_type: type, document_number: number })
    },
    documentCopy(number) {
      return call('Document.Copy', { document_type: type, document_number: number })
    },
    async documentList(q: ListQuery) {
      const body: Record<string, unknown> = {
        from_document_type: type, to_document_type: type, from_date: q.fromDate, to_date: q.toDate,
      }
      if (q.customerId !== undefined) { body.from_customer_id = q.customerId; body.to_customer_id = q.customerId }
      if (q.number !== undefined) { body.from_document_number = q.number; body.to_document_number = q.number }
      const r = await call<unknown>('Document.List', body)
      if (r.kind !== 'ok') return r
      const list = Array.isArray(r.data) ? r.data : (r.data as { document_list?: unknown } | null)?.document_list
      // "Found nothing" allows a resend, so an answer in an unknown shape must not look like an empty list.
      if (!Array.isArray(list)) return { kind: 'unsure', why: 'bad_json', message: 'Document.List: no list in the answer' }
      return { kind: 'ok', data: list as RivhitListRow[] }
    },
  }
}

/** The Rivhit token through the service client. '' when there is none. */
export async function fetchRivhitToken(admin: { rpc: (fn: string) => PromiseLike<{ data: unknown; error: unknown }> }): Promise<string> {
  const { data, error } = await admin.rpc('_get_rivhit_token')
  return error || typeof data !== 'string' ? '' : data
}
