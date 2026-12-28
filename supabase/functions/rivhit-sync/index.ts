// rivhit-sync — the 15-minute (products) and nightly (products + customers)
// pull from Rivhit into the site. Mirror of the deployed function
// (mcdchalyzeqjkkgfeznd, v22). Change here AND deploy there.
//
// v23 (2026-12-28): a list that is not whole changes nothing (guard.ts). Until
// now only an EMPTY list of products was refused. Rivhit went down on 26.12
// after a suspected attack on its servers; when it is back it may first answer
// with a part of its data, and the rest of the shop would have left the site.
// The run ends as an error with SHORT_LIST, and the next one asks again. Only
// a signed-in manager can say `accept: true` (he looked in Rivhit, and it is
// so); the scheduler cannot.
//
// v22 deployed 2026-10-21, after supabase/2026-10-agent-customers.sql
// was applied on production (the customers.agent_id column it writes).
//
// v22 (2026-10-21): customers also carry their Rivhit agent number
// (customers.agent_id, from Customer.List's agent_id; 0 = none → null).
// The trg_reassign_on_card_agent trigger then follows it onto every site
// account linked to that card (supabase/2026-10-agent-customers.sql). Needs
// that migration first: without the column the customer upsert would fail.
//
// v21 (2026-09-27): the sync now RECOGNISES group moves. When the owner's
// father moves an item to "ניגמרים" (or any group the site does not sell),
// the item used to be hidden but kept its OLD group in the database — 222
// such items were found, still filed as "מוצרי בנים" etc., with no record of
// the move. Now every item the site does not sell gets its real Rivhit group
// written (group_id + category), and the products trigger
// trg_log_rivhit_move logs the move with its time into rivhit_moves, which
// the manager dashboard shows. Read-only against Rivhit, as always. The
// summary reports group_moves; dryrun computes it without writing.
//
// v20 (2026-09-18): Item.Groups is no longer optional. It used to be wrapped
// in a silent catch — if that one call failed or came back empty, every
// product was still written, with category '' — and since the catalogue's
// category lists are built from active products' categories, one bad
// Rivhit response would have emptied every category on the site for 15
// minutes and shown "no category" everywhere. Now the run aborts (status
// 'error', nothing written) and the next run, 15 minutes later, retries.
// Everything else is byte-for-byte v19.
import { createClient } from 'jsr:@supabase/supabase-js@2'
import { shortList } from './guard.ts'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } })
const BASE = 'https://api.rivhit.co.il/online/RivhitOnlineAPI.svc'
const EXCLUDE_NAME = /נ[י]?גמר/
const EXCLUDE_IDS = new Set<number>([999])

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
  let body: Record<string, unknown> = {}
  try { body = await req.json() } catch { /* */ }
  const mode = (body.mode as string) || 'dryrun'
  const what = (body.what as string) || 'both'

  // v8 auth gate: the function used to be callable by anyone. Now a call must
  // carry either the scheduler's shared secret (vault: sync_trigger_secret,
  // sent by the pg_cron jobs) or a logged-in MANAGER's JWT (the admin
  // "עדכן עכשיו" button).
  let allowed = false, accept = false
  const { data: secret } = await admin.rpc('_get_sync_secret')
  if (secret && typeof body.key === 'string' && body.key === secret) allowed = true
  if (!allowed) {
    const auth = req.headers.get('authorization') || ''
    const jwt = auth.replace(/^Bearer\s+/i, '')
    if (jwt) {
      const { data: u } = await admin.auth.getUser(jwt)
      const uid = u?.user?.id
      if (uid) {
        const { data: prof } = await admin.from('profiles').select('role').eq('id', uid).maybeSingle()
        if (prof?.role === 'manager') { allowed = true; accept = body.accept === true }
      }
    }
  }
  if (!allowed) return json({ error: 'unauthorized' }, 401)

  const { data: tok, error: tokErr } = await admin.rpc('_get_rivhit_token')
  if (tokErr || !tok) return json({ error: 'no Rivhit token in vault' }, 400)
  const { data: run, error: runErr } = await admin.from('rivhit_sync_runs').insert({ mode, what, status: 'running' }).select('id').single()
  if (runErr) return json({ error: runErr.message }, 400)
  const runId = run!.id as string

  async function rivhit(path: string) {
    const r = await fetch(`${BASE}/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' }, body: JSON.stringify({ api_token: tok }) })
    const txt = await r.text()
    try { return JSON.parse(txt) } catch { throw new Error(`${path}: HTTP ${r.status}: ${txt.slice(0,150)}`) }
  }
  async function upsertAll(table: string, rows: any[], conflict: string) {
    for (let i = 0; i < rows.length; i += 500) {
      const { error } = await admin.from(table).upsert(rows.slice(i, i + 500), { onConflict: conflict })
      if (error) throw new Error(`${table} upsert @${i}: ${error.message}`)
    }
  }

  const work = (async () => {
    const summary: any = {}
    try {
      const nowIso = new Date().toISOString()

      if (what === 'products' || what === 'both') {
        const groupName = new Map<number, string>()
        const excluded = new Set<number>(EXCLUDE_IDS)
        // Group names ARE the site's categories. A failed or empty answer here
        // must abort the run, not fall through: writing 900 products with an
        // empty category would blank every category on the site until the
        // next run. (The audit function has refused an empty group list since
        // day one; the sync now holds itself to the same rule.)
        const g = await rivhit('Item.Groups')
        const gl: any[] = (g?.data && g.data.item_group_list) || []
        if (g?.error_code !== 0 || gl.length === 0) {
          throw new Error(`Item.Groups error_code ${g?.error_code}: ${g?.client_message || 'empty group list'} — nothing written, will retry next run`)
        }
        for (const x of gl) {
          const nm = String(x.item_group_name || '').trim()
          groupName.set(x.item_group_id, nm)
          if (EXCLUDE_NAME.test(nm)) excluded.add(x.item_group_id)
        }
        summary.excluded_groups = [...excluded]
        summary.groups = gl.length

        const j = await rivhit('Item.List')
        if (j?.error_code !== 0) throw new Error(`Item.List error_code ${j?.error_code}: ${j?.client_message}`)
        const items: any[] = (j.data && j.data.item_list) || []
        const rows = items
          .filter((it) => it.item_id > 0 && (it.item_name || '').trim() && Number(it.sale_nis) > 0 && !excluded.has(it.item_group_id))
          .map((it) => ({
            rivhit_id: it.item_id,
            name: String(it.item_name).trim(),
            description: (it.item_extended_description || '').trim(),
            price: Number(it.sale_nis) || 0,
            sku: (String(it.item_part_num || '').trim() || String(it.barcode || '').trim()) || null,
            barcode: String(it.barcode || '').trim(),
            group_id: it.item_group_id ?? null,
            category: groupName.get(it.item_group_id) || '',
            stock_quantity: Number(it.quantity) || 0,
            picture_link: (it.picture_link || '').trim(),
            emoji: '🧸', in_stock: true, is_active: true, updated_at: nowIso,
          }))
        const { count: existing } = await admin.from('products').select('rivhit_id', { count: 'exact', head: true }).not('rivhit_id', 'is', null)
        if (rows.length === 0 && (existing || 0) > 0) throw new Error('Item.List returned 0 sellable while DB has products — aborting to avoid wipe')

        // v21 — group moves of items the site does NOT sell (ניגמרים above all).
        // Sellable items already carry their group in the upsert below; this
        // covers the rest: items already known to the site whose recorded
        // group differs from the one Rivhit reports now.
        const sellable = new Set<number>(rows.map((r) => r.rivhit_id))
        const dbGroup = new Map<number, number | null>()
        const shown: number[] = []
        for (let from = 0; ; from += 1000) {
          const { data, error } = await admin.from('products').select('rivhit_id,group_id,is_active')
            .not('rivhit_id', 'is', null).order('rivhit_id', { ascending: true }).range(from, from + 999)
          if (error) throw new Error(`products read: ${error.message}`)
          for (const r of (data ?? []) as { rivhit_id: number; group_id: number | null; is_active: boolean | null }[]) {
            dbGroup.set(Number(r.rivhit_id), r.group_id)
            if (r.is_active) shown.push(Number(r.rivhit_id))
          }
          if (!data || data.length < 1000) break
        }
        const short = accept ? null : shortList('מוצרים', shown, new Set(items.map((it) => Number(it.item_id))), sellable)
        if (short) throw new Error(short)
        const moves = new Map<number, number[]>()
        for (const it of items) {
          const iid = Number(it.item_id)
          const gid = it.item_group_id
          if (!(iid > 0) || gid == null || sellable.has(iid) || !dbGroup.has(iid)) continue
          if (dbGroup.get(iid) === gid) continue
          if (!moves.has(gid)) moves.set(gid, [])
          moves.get(gid)!.push(iid)
        }
        summary.group_moves = {
          count: [...moves.values()].reduce((n, a) => n + a.length, 0),
          to: Object.fromEntries([...moves.entries()].map(([g, a]) => [`${g} ${groupName.get(g) || ''}`.trim(), a.length])),
        }

        if (mode === 'sync') {
          await upsertAll('products', rows, 'rivhit_id')
          // Not sellable → never active; the group written is Rivhit's own, so
          // the database now says "ניגמרים" when Rivhit does.
          for (const [gid, ids] of moves) {
            for (let i = 0; i < ids.length; i += 200) {
              const { error } = await admin.from('products')
                .update({ group_id: gid, category: groupName.get(gid) || '', is_active: false })
                .in('rivhit_id', ids.slice(i, i + 200))
              if (error) throw new Error(`group move @${gid}: ${error.message}`)
            }
          }
          await admin.from('products').update({ is_active: false }).lt('updated_at', nowIso).not('rivhit_id', 'is', null)
        }
        summary.products = { from_rivhit: items.length, synced: rows.length, hidden_groups: [...excluded], mode }
      }

      if (what === 'customers' || what === 'both') {
        const j = await rivhit('Customer.List')
        if (j?.error_code !== 0) throw new Error(`Customer.List error_code ${j?.error_code}: ${j?.client_message}`)
        const cs: any[] = (j.data && j.data.customer_list) || []
        const rows = cs
          .filter((c) => c.customer_id > 0 && [c.first_name, c.last_name].filter(Boolean).join(' ').trim())
          .map((c) => ({
            rivhit_id: c.customer_id,
            name: [c.first_name, c.last_name].filter(Boolean).join(' ').trim(),
            city: (c.city || '').trim(), phone: String(c.phone || '').trim(),
            email: String(c.email || '').toLowerCase().trim(),
            vat_number: String(c.vat_number ?? '').replace(/\D/g, ''),
            price_list_id: c.price_list_id ?? null, discount_percent: Number(c.discount_percent) || 0,
            agent_id: Number(c.agent_id) > 0 ? Number(c.agent_id) : null,
            is_active: true, updated_at: nowIso,
          }))
        const cards: number[] = []
        for (let from = 0; ; from += 1000) {
          const { data, error } = await admin.from('customers').select('rivhit_id')
            .eq('is_active', true).not('rivhit_id', 'is', null).order('rivhit_id', { ascending: true }).range(from, from + 999)
          if (error) throw new Error(`customers read: ${error.message}`)
          cards.push(...((data ?? []) as { rivhit_id: number }[]).map((r) => Number(r.rivhit_id)))
          if (!data || data.length < 1000) break
        }
        const named = new Set<number>(rows.map((r) => Number(r.rivhit_id)))
        const short = accept ? null : shortList('לקוחות', cards, named, named)
        if (short) throw new Error(short)
        if (mode === 'sync' && rows.length > 0) {
          await upsertAll('customers', rows, 'rivhit_id')
          await admin.from('customers').update({ is_active: false }).lt('updated_at', nowIso).not('rivhit_id', 'is', null)
        }
        summary.customers = { from_rivhit: cs.length, synced: rows.length, mode }
      }

      await admin.from('rivhit_sync_runs').update({ status: 'done', summary, finished_at: new Date().toISOString() }).eq('id', runId)
    } catch (e) {
      await admin.from('rivhit_sync_runs').update({ status: 'error', error: String((e as Error)?.message ?? e), summary, finished_at: new Date().toISOString() }).eq('id', runId)
    }
  })()
  // @ts-ignore
  EdgeRuntime.waitUntil(work)
  return json({ run_id: runId })
})
