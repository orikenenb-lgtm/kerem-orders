// collect-sync/reader.ts — questions to Rivhit, and nothing but questions.
//
// The address, the judgement of an answer and the token come from the adapter of the quotes (quotes/rivhit.ts), as it
// is. Its own calls are for quotes only and some of them write, so they are not used here: this file knows only the
// methods below, and none of them changes anything in Rivhit.

import type { RivhitResult } from '../quotes/engine.ts'
import { RIVHIT_BASE, classify } from '../quotes/rivhit.ts'

export const READS = [
  'Document.TypeList', 'Document.List', 'Document.Details', 'Receipt.List', 'Customer.OpenDocuments', 'Customer.List', 'Accounting.PnLReport',
] as const
export type Read = typeof READS[number]
export type Reader = (method: Read, body?: Record<string, unknown>) => Promise<RivhitResult<unknown>>

/** Rivhit's "there is nothing": an answer, and not a fault. */
export const NO_DATA = -2

export interface ReaderOpts {
  token: string
  fetchImpl?: typeof fetch
  timeoutMs?: number
  /** One call a second: 60 of the 200 a minute that everything here shares. */
  minIntervalMs?: number
  sleep?: (ms: number) => Promise<void>
  nowMs?: () => number
}

export function rivhitReader(o: ReaderOpts): Reader {
  const doFetch = o.fetchImpl ?? fetch
  const interval = o.minIntervalMs ?? 1000
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const nowMs = o.nowMs ?? (() => Date.now())
  let nextAt = 0
  return async (method, body = {}) => {
    if (!READS.includes(method)) throw new Error('not a reading') // also when the types are gone at run time
    if (!o.token) return { kind: 'unsure', why: 'not_sent', message: '' }
    const at = Math.max(nowMs(), nextAt)
    nextAt = at + interval
    if (at > nowMs()) await sleep(at - nowMs())
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), o.timeoutMs ?? 40_000)
    try {
      const res = await doFetch(`${RIVHIT_BASE}/${method}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ ...body, api_token: o.token }), signal: ac.signal,
      })
      const text = await res.text()
      // The documentation shows "no data" under HTTP 500 too.
      if (res.status !== 200 && res.status !== 429 && noData(text)) return { kind: 'refused', code: NO_DATA, message: '' }
      return classify<unknown>(res.status, text, () => '') // Rivhit's words are not needed, and may hold anything
    } catch (e) {
      return { kind: 'unsure', why: ac.signal.aborted ? 'timeout' : 'network', message: (e as Error)?.name ?? '' }
    } finally { clearTimeout(timer) }
  }
}
function noData(text: string): boolean {
  try { return /^-2(\D|$)/.test(String(JSON.parse(text)?.error_code)) } catch { return false }
}
