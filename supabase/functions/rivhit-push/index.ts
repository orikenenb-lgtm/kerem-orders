// rivhit-push — orders of the site to Rivhit, and the mail about a new order.
//
//   people    a signed-in user: push_order (his own order, or a manager's any).
//             Managers only: create_customer, resolve_test, notify_test, send_doc.
//   pg_cron   header x-inventory-cron with the secret that lives only in the
//             database. It opens run_due and rivhit_alert and nothing else.
//
// How an order is sent without ever being doubled: engine.ts. A customer card: card.ts.
// An order that a customer made himself waits for a manager first (orders.approval). The database does not give it out before
// (orders_push_claim); here the owner only hears of it, from the page that made it or from the job when that page was closed.
// Needs supabase/2026-12-order-prices-and-new-customers.sql and supabase/2026-12-customer-link.sql.
// Writes to Rivhit, create only: Customer.New, Document.New (type 6), Document.Send.
// Logs: one JSON line per request, without names, texts, tokens or addresses.

import { createClient } from 'jsr:@supabase/supabase-js@2'
import type { RivhitResult } from '../quotes/engine.ts'
import { classify, fetchRivhitToken, liveRivhit } from '../quotes/rivhit.ts'
import { type CardDeps, cardRows, findCard } from './card.ts'
import { type Deps, type PushResult, pushOrder, runDue } from './engine.ts'
import { type Alert, alertMail, type CardRow, matchCard, orderMail, type Person } from './lib.ts'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-region',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Max-Age': '7200',
}
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } })
const BASE = 'https://api.rivhit.co.il/online/RivhitOnlineAPI.svc'
const ORDER_DOC_TYPE = 6 // הצעת מחיר
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** Supabase ends a request at 150 s, and one order takes up to 100. */
const START_UNTIL_MS = 45_000
/** An order of 70 lines takes Rivhit a while, and a call that is cut off says nothing about what it made. */
const CALL_MS = 30_000
/** Until a mail about an order that waits for him is tried again. When nobody knows whether one left: so many of them, each time a
 *  quarter of an hour later than the time before, which is nearly 4 hours. */
const TELL_AGAIN_MS = 15 * 60_000, TELL_TRIES = 6

/** Same time for every wrong guess of the same length. */
function sameSecret(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  const started = Date.now()
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false, autoRefreshToken: false } })

  // deno-lint-ignore no-explicit-any
  let body: any = {}
  try { body = (await req.json()) ?? {} } catch { /* an empty request is an unknown action */ }
  const action = String(body.action ?? '')
  const cron = req.headers.get('x-inventory-cron')
  const log = (f: Record<string, unknown>) => console.log(JSON.stringify({ evt: 'rivhit-push', by: cron === null ? 'user' : 'cron', ...f, ms: Date.now() - started }))

  async function rpc<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
    const { data, error } = await admin.rpc(fn, args)
    if (error) throw new Error(`${fn}: ${error.code ?? 'failed'}`)
    return data as T
  }

  /** One call to Rivhit outside the engine. An answer that is not JSON is an error, without its text. */
  async function rivhit(token: string, path: string, payload: Record<string, unknown>) {
    const r = await fetch(`${BASE}/${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ api_token: token, ...payload }), signal: AbortSignal.timeout(CALL_MS),
    })
    const t = await r.text()
    try { return JSON.parse(t) } catch { throw new Error(`${path}: HTTP ${r.status}`) }
  }

  /** One question about a customer card, with the same strictness as a document: only a clear answer counts. */
  async function ask<T>(token: string, path: string, payload: Record<string, unknown>): Promise<RivhitResult<T>> {
    try {
      const r = await fetch(`${BASE}/${path}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ api_token: token, ...payload }), signal: AbortSignal.timeout(CALL_MS),
      })
      return classify<T>(r.status, await r.text(), (t) => t.split(token).join('***'))
    } catch { return { kind: 'unsure', why: 'network', message: path } }
  }

  /** no = it certainly did not leave. unclear = it may have. */
  async function mail(subject: string, message: string): Promise<'sent' | 'no' | 'unclear'> {
    try {
      const { data } = await admin.from('order_push_settings').select('notify_email').maybeSingle()
      const to = String(data?.notify_email ?? '')
      if (!to.includes('@')) return 'no'
      const r = await fetch(`https://formsubmit.co/ajax/${to}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ _subject: subject, הודעה: message, _template: 'box' }), signal: AbortSignal.timeout(10_000),
      })
      return r.ok ? 'sent' : r.status >= 400 && r.status < 500 ? 'no' : 'unclear'
    } catch { return 'unclear' } // never holds up an order
  }

  /** What card.ts needs. */
  function cardDeps(token: string): CardDeps {
    return {
      now: () => new Date(),
      account: async (id) => {
        const { data, error } = await admin.from('profiles').select('rivhit_customer_id,business_name,full_name,phone,email,vat_number').eq('id', id).maybeSingle()
        if (error) throw new Error('profiles: failed')
        return data as (Person & { rivhit_customer_id: number | null }) | null
      },
      agentOf: async (id) => Number((await admin.from('customers').select('agent_id').eq('rivhit_id', id).limit(1).maybeSingle()).data?.agent_id) || 0,
      stored: async () => {
        const list: CardRow[] = []
        for (let from = 0; ; from += 1000) {
          const { data, error } = await admin.from('customers').select('rivhit_id,name,phone,email,vat_number,agent_id').eq('is_active', true).order('rivhit_id').range(from, from + 999)
          if (error) return null
          list.push(...((data ?? []) as CardRow[]))
          if ((data ?? []).length < 1000) return list
        }
      },
      live: async () => {
        const r = await ask<unknown>(token, 'Customer.List', {})
        if (r.kind !== 'ok') return r
        const rows = cardRows(r.data)
        return rows ? { kind: 'ok', data: rows } : { kind: 'unsure', why: 'bad_json', message: 'Customer.List: no list in the answer' }
      },
      customerNew: (b) => ask(token, 'Customer.New', b),
      learn: async (c) => {
        const { error } = await admin.from('customers').upsert({
          rivhit_id: c.rivhit_id, name: c.name, phone: c.phone, email: c.email, vat_number: c.vat_number, city: c.city ?? '', agent_id: c.agent_id ?? null, is_active: true, updated_at: new Date().toISOString(),
        }, { onConflict: 'rivhit_id' })
        // Not lost: the order keeps the number, and the next sync brings the card.
        if (error) log({ action: 'learn_card', failed: error.code ?? true })
      },
      link: async (user, id) => { await admin.from('profiles').update({ rivhit_customer_id: id }).eq('id', user) },
    }
  }

  /** A function of the database that answers with ids: as strings, or as rows with one field. */
  const ids = async (fn: string): Promise<string[]> =>
    ((await rpc<unknown[]>(fn)) ?? []).map((x) => (typeof x === 'string' ? x : String((x as Record<string, unknown> | null)?.[fn] ?? ''))).filter(Boolean)

  function deps(token: string): Deps {
    return {
      rivhit: liveRivhit({ token, timeoutMs: CALL_MS }) as unknown as Deps['rivhit'],
      db: {
        due: () => ids('orders_push_due'),
        claim: (id, t, person) => rpc('orders_push_claim', { p_id: id, p_token: t, p_person: person, p_new: true }),
        save: (id, t, patch, release) => rpc('orders_push_save', { p_id: id, p_token: t, p_patch: patch, p_release: release }),
        taken: async (numbers, but) => ((await rpc<unknown[]>('orders_docs_taken', { p_numbers: numbers, p_but: but })) ?? []).map(Number),
        beginCard: (id, t, keys, readAt) => rpc('orders_card_begin', { p_id: id, p_token: t, p_keys: keys, p_read_at: readAt }),
      },
      card: (o, begin) => findCard(cardDeps(token), o, begin),
    }
  }

  /** The owner hears of an order once, whatever became of it, and once more when one that waited is in. */
  async function tell(r: PushResult): Promise<void> {
    if (!r.order) return
    const late = !!r.order.told_at
    if (late && r.outcome !== 'sent' && r.outcome !== 'refused' && r.outcome !== 'stuck') return
    if (late && Date.now() - Date.parse(r.order.told_at!) < 60_000) return
    const { data: o } = await admin.from('orders').select('business_name,contact_name,contact_phone,contact_email,customer_name,note,total').eq('id', r.id).maybeSingle()
    if (!o) return
    const { subject, text } = orderMail(o, r.order.items, r, late)
    if (await mail(subject, text) === 'sent') await admin.from('orders').update({ push_told_at: new Date().toISOString() }).eq('id', r.id)
  }

  /** An order that waits for his approval: once, also when the page asks twice. `tried` = push_attempts as it was read: whoever comes
   *  second does not find that any more. He is told only when the mail left; until then the order comes back to the job by itself, also
   *  when this function is stopped in the middle. */
  async function tellWaiting(id: string, tried: number): Promise<void> {
    const later = (ms: number) => new Date(Date.now() + ms).toISOString()
    const { data: o } = await admin.from('orders').update({ push_attempts: tried + 1, push_next_at: later(TELL_AGAIN_MS * (tried + 1)) })
      .eq('id', id).eq('approval', 'waiting').is('push_told_at', null).eq('push_attempts', tried)
      .select('business_name,contact_name,contact_phone,contact_email,customer_name,note,total,order_items(name:product_name,quantity,price:unit_price)').maybeSingle()
    const items = (o?.order_items ?? []) as unknown as { name: string | null; quantity: number; price: number }[]
    if (!o) return
    const { subject, text } = orderMail(o, items, { outcome: 'approval' }, false)
    // Without lines it is not an order yet, and a mail that certainly did not leave was none: neither counts.
    const how = items.length ? await mail(subject, text) : 'no'
    if (how === 'no') await admin.from('orders').update({ push_attempts: tried, push_next_at: later(items.length ? TELL_AGAIN_MS : 60_000) }).eq('id', id).eq('approval', 'waiting')
    else if (how === 'sent' || tried + 1 >= TELL_TRIES) await admin.from('orders').update({ push_told_at: later(0) }).eq('id', id)
  }

  /** For the job: those that nobody told him of. Never holds up the orders that go to Rivhit. */
  async function tellAllWaiting(): Promise<number> {
    try {
      const list = await ids('orders_to_tell')
      if (!list.length) return 0
      // Asked together with push_next_at: another run of the job may have taken one in between.
      const { data } = await admin.from('orders').select('id,push_attempts').in('id', list).lte('push_next_at', new Date().toISOString())
      await Promise.all((data ?? []).map((o) => tellWaiting(o.id, o.push_attempts).catch(() => log({ action: 'tell_waiting', id: o.id, failed: true }))))
      return list.length
    } catch (e) { log({ action: 'tell_waiting', failed: String((e as Error)?.message ?? '').slice(0, 40) }); return 0 }
  }

  /** Rivhit went away or came back: one mail. Taken from the database before it leaves, so a second call finds nothing. */
  async function alert(): Promise<string> {
    const a = await rpc<Alert | null>('rivhit_alert_take')
    if (!a) return 'nothing'
    const { subject, text } = alertMail(a)
    const r = await mail(subject, text)
    if (r === 'no') await rpc('rivhit_alert_undo', { p_id: a.id })
    return `${a.kind} ${r}`
  }

  try {
    if (cron !== null) {
      const secret = await rpc<string>('_get_inventory_cron_secret')
      if (!['run_due', 'rivhit_alert'].includes(action) || typeof secret !== 'string' || secret.length < 32 || !sameSecret(secret, cron)) return json({ error: 'forbidden' }, 403)
      if (action === 'rivhit_alert') {
        const result = await alert()
        log({ action, result })
        return json({ result })
      }
      const told = tellAllWaiting() // needs no Rivhit
      try {
        const token = await fetchRivhitToken(admin)
        if (!token) return json({ error: 'no Rivhit token' }, 500)
        const done = await runDue(deps(token), started + START_UNTIL_MS)
        await Promise.all(done.map(tell))
        log({ action, told: await told, results: done.map((r) => ({ id: r.id, outcome: r.outcome, doc_id: r.doc_id })) })
        return json({ results: done.map(({ id, outcome, doc_id }) => ({ id, outcome, doc_id })) })
      } finally { await told } // whatever became of the rest: after the answer nothing here goes on for sure
    }

    const jwt = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '')
    const uid = jwt ? (await admin.auth.getUser(jwt)).data?.user?.id ?? null : null
    if (!uid) return json({ error: 'not signed in' }, 401)
    const isManager = (await admin.from('profiles').select('role').eq('id', uid).maybeSingle()).data?.role === 'manager'
    const token = await fetchRivhitToken(admin)
    if (!token) return json({ error: 'no Rivhit token' }, 500)

    if (action === 'push_order') {
      const id = body.order_id
      if (typeof id !== 'string' || !UUID.test(id)) return json({ error: 'missing order_id' }, 400)
      const { data: o } = await admin.from('orders').select('user_id,rivhit_doc_id,push_state,push_attempts,approval,push_told_at').eq('id', id).maybeSingle()
      if (!o) return json({ error: 'order not found' }, 404)
      if (o.user_id !== uid && !isManager) return json({ error: 'forbidden' }, 403)
      if (o.rivhit_doc_id) return json({ ok: true, already: true, doc_id: o.rivhit_doc_id })
      if (o.approval === 'waiting' || o.approval === 'declined') {
        if (o.approval === 'waiting' && !o.push_told_at && !o.push_attempts) await tellWaiting(id, 0) // tried already: the job goes on
        log({ action, id, outcome: o.approval })
        return json({ ok: true, waiting: true, state: 'approval' })
      }
      // Only a manager who asks may send one that was cancelled or refused, or that has to wait. The order that somebody (an agent) made
      // just now is due at once: the minute before the job takes it is for a page that was closed. The database decides, in one step.
      if (!isManager && o.push_state === 'waiting' && !o.push_attempts) {
        await admin.from('orders').update({ push_next_at: new Date(Date.now() - 60_000).toISOString() }).eq('id', id).eq('push_state', 'waiting').eq('push_attempts', 0)
      }
      // The page may be closed right after the tap. Let it finish anyway.
      const run = (async () => { const r = await pushOrder(deps(token), id, isManager); await tell(r); return r })()
      const edge = (globalThis as { EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void } }).EdgeRuntime
      edge?.waitUntil?.(run.catch(() => {}))
      const r = await run
      log({ action, id, outcome: r.outcome, doc_id: r.doc_id })
      if (r.doc_id) return json({ ok: true, doc_id: r.doc_id })
      if (r.outcome === 'busy') return json({ ok: true, waiting: true, state: 'busy' })
      if (r.outcome === 'waiting' || r.outcome === 'unsure') return json({ ok: true, waiting: true, state: r.outcome, message: r.error })
      return json({ error: r.error ?? 'push failed', state: r.outcome }, 400)
    }

    if (!isManager) return json({ error: 'manager only' }, 403)
    if (action === 'create_customer') {
      const c = body.customer || {}
      const j = await rivhit(token, 'Customer.New', {
        last_name: c.last_name || '', first_name: c.first_name || '', address: c.address || '', city: c.city || '',
        phone: c.phone || '', email: c.email || '', vat_number: c.vat_number ?? undefined, comments: c.comments || 'לקוח אתר כרם טויס',
      })
      if (j?.error_code !== 0) return json({ error: `Rivhit: ${j?.client_message || j?.error_code}` }, 400)
      return json({ ok: true, customer_id: j?.data?.customer_id ?? null, raw: j?.data })
    }
    if (action === 'resolve_test') {
      const user = String(body.user_id ?? ''), d = cardDeps(token)
      const who = UUID.test(user) ? await d.account(user) : null
      if (!who) return json({ ok: true, id: null, how: 'לא נמצא חשבון הלקוח' })
      if (who.rivhit_customer_id) return json({ ok: true, id: who.rivhit_customer_id, how: 'linked' })
      const hit = matchCard(who, (await d.stored()) ?? [])
      return json({ ok: true, id: hit?.row.rivhit_id ?? null, how: hit?.how ?? 'would_create' })
    }
    if (action === 'notify_test') return json({ ok: 'sent' === await mail('בדיקת התראות — כרם טויס', 'זוהי הודעת בדיקה. אם קיבלת — ההתראות עובדות!') })
    if (action === 'send_doc') {
      const { data } = await admin.from('order_push_settings').select('notify_email').maybeSingle()
      const j = await rivhit(token, 'Document.Send', {
        document_type: Number(body.document_type) || ORDER_DOC_TYPE, document_number: Number(body.document_number), email: String(body.email || data?.notify_email || ''),
      })
      if (j?.error_code !== 0) return json({ error: `Rivhit: ${j?.client_message || j?.error_code}` }, 400)
      return json({ ok: true })
    }
    return json({ error: 'unknown action' }, 400)
  } catch (e) {
    log({ action: 'exception', kind: (e as Error)?.name ?? 'Error', where: String((e as Error)?.message ?? '').split(':')[0].slice(0, 40) })
    return json({ error: 'השליחה לרווחית לא הושלמה. ההזמנה שמורה.' }, 500)
  }
})
