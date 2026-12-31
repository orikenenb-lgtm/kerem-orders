// collect-sync — reads from Rivhit what customers owe, what they bought, and the lines of the quotes. Never writes to Rivhit (reader.ts).
//
//   {"mode": "probe"}    asks once for every kind of answer and stores the names and types of the fields, no value.
//                        By hand on the first day: docs/collect/RUNBOOK.md. Managers, and pg_cron.
//   {"mode": "run"}      what is due, for up to 100 seconds. The rest goes on in the next run. pg_cron only.
//   {"mode": "refresh"}  the debts and the newest month, now. Managers.
//   {"mode": "accept"}   the same, and the smaller debts that were held are believed. Managers.
//
// pg_cron carries the header x-inventory-cron with the secret that lives only in the database.
// "run", "refresh" and "accept" do nothing before collect_settings.enabled is on.
// Logs: one JSON line per request, without names, numbers of documents, sums or tokens.

import { createClient } from 'jsr:@supabase/supabase-js@2'
import { fetchRivhitToken } from '../quotes/rivhit.ts'
import { type Db, probe, sync } from './engine.ts'
import { quoteCopier } from './quotes.ts'
import { rivhitReader } from './reader.ts'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-region',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Max-Age': '7200',
}
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } })
/** No new question after this. One takes up to 40 seconds, and Supabase ends a request at 150. */
const BUDGET_MS = 100_000
const PERSON_MS = 25_000

/** Same time for every wrong guess of the same length. */
function sameSecret(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'method' }, 405)
  const started = Date.now()
  const cron = req.headers.get('x-inventory-cron')
  const body = (await req.json().catch(() => null)) as { mode?: unknown } | null
  const mode = typeof body?.mode === 'string' && ['probe', 'run', 'refresh', 'accept'].includes(body.mode) ? body.mode : ''
  const log = (f: Record<string, unknown>) => console.log(JSON.stringify({ evt: 'collect-sync', by: cron === null ? 'user' : 'cron', mode: mode || '?', ...f, ms: Date.now() - started }))
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } })

  async function rpc<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
    const { data, error } = await admin.rpc(fn, args)
    if (error) throw new Error(`${fn}: ${error.code || 'failed'}`)
    return data as T
  }
  const run = crypto.randomUUID()
  const db: Db = {
    work: (person) => rpc('collect_work', { p_person: person }),
    begin: () => rpc('collect_begin', { p_token: run }),
    end: () => rpc('collect_end', { p_token: run }),
    fail: (part, code) => rpc('collect_fail', { p_part: part, p_code: code }),
    types: (rows) => rpc('collect_store_types', { p_rows: rows }),
    open: (rows, accept) => rpc('collect_store_open', { p_rows: rows, p_accept: accept }),
    balances: (rows) => rpc('collect_store_balances', { p_rows: rows }),
    docs: (month, rows) => rpc('collect_store_docs', { p_month: month, p_rows: rows }),
    receipts: (month, rows) => rpc('collect_store_receipts', { p_month: month, p_rows: rows }),
    waiting: async (limit) => (await rpc<{ doc_type: number; doc_number: number; amount: number }[] | null>('collect_docs_wait', { p_limit: limit })) ?? [],
    lines: (type, number, rows, error) => rpc('collect_store_lines', { p_type: type, p_number: number, p_rows: rows, p_error: error }),
    pnl: (year, rows) => rpc('collect_store_pnl', { p_year: year, p_rows: rows }),
    quotesWaiting: async (limit) => (await rpc<number[] | null>('collect_quotes_wait', { p_limit: limit })) ?? [],
    copiesWaiting: async (limit) => (await rpc<{ doc_type: number; doc_number: number }[] | null>('rivhit_copies_wait', { p_limit: limit })) ?? [],
    keep: (type, number, details, error) => rpc('rivhit_copy_keep', { p_type: type, p_number: number, p_details: details, p_error: error }),
    quoteFailed: (number, code) => rpc('collect_quote_failed', { p_number: number, p_error: code }),
    probe: (method, outcome, fields) => rpc('collect_save_probe', { p_method: method, p_outcome: outcome, p_fields: fields }),
  }

  try {
    if (cron !== null) {
      const secret = await rpc<string>('_get_inventory_cron_secret')
      if (typeof secret !== 'string' || secret.length < 32 || !sameSecret(secret, cron) || (mode !== 'run' && mode !== 'probe')) return json({ error: 'forbidden' }, 403)
    } else {
      const jwt = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '')
      const { data: who } = jwt ? await admin.auth.getUser(jwt) : { data: null }
      if (!who?.user?.id) return json({ error: 'auth' }, 401)
      const { data: p, error } = await admin.from('profiles').select('role').eq('id', who.user.id).maybeSingle()
      if (error || p?.role !== 'manager' || !mode || mode === 'run') return json({ error: 'forbidden' }, 403)
    }
    const token = await fetchRivhitToken(admin)
    if (!token) { log({ outcome: 'no token' }); return json({ error: 'no Rivhit token' }, 500) }
    const read = rivhitReader({ token })
    const copyQuote = quoteCopier(read, async (number, details, hash) => {
      const r = await rpc<{ dropped_marks?: unknown[] } | null>('quotes_store_details', { p_number: number, p_details: details, p_hash: hash })
      return { dropped_marks: r?.dropped_marks ?? [] }
    })
    const deps = { db, read, copyQuote }
    if (mode === 'probe') {
      const at = new Date(started)
      // Last month: the first days of a month may have no invoice yet.
      const month = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() - 1, 1))
      const answers = await probe(deps, month.getUTCFullYear(), month.toISOString().slice(0, 10))
      log({ outcome: 'ok', answers: answers.map((a) => `${a.method} ${a.outcome}`) })
      return json({ answers })
    }
    const person = mode !== 'run'
    const r = await sync(deps, { deadline: started + (person ? PERSON_MS : BUDGET_MS), person, accept: mode === 'accept' })
    log({ outcome: r.outcome, done: r.done.length, lines: r.lines, quotes: r.quotes, copies: r.copies, failed: r.failed })
    return json(r)
  } catch (e) {
    log({ outcome: 'exception', what: String((e as Error)?.message ?? '').slice(0, 80) })
    return json({ error: 'internal' }, 500)
  }
})
