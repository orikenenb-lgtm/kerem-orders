// customer-link — a customer opens his personal link (/go/#<secret>) and is signed in, without a password and without a form.
//
//   { token }          → { status: "open", token_hash, type }  a one-time token of Supabase Auth. The page redeems it (verifyOtp).
//                      | { status: "gone" }   no such link, cancelled, or the card is closed. Always the same answer.
//                      | { status: "busy" }   too many tries.
//   { token, have }    `have`: the user who is signed in on this device. Nobody is ever signed out by this:
//                      | { status: "same" }   it is his own account, and his session is alive. Nothing to do.
//                      | { status: "other", name }  it is another one. The page asks him, and comes back without `have`.
//
// Public (verify_jwt off): the secret in the body is the key, 192 random bits. The database holds only its hash, and the rules:
// supabase/2026-12-customer-link.sql. No password and no service key ever leaves this server, and no mail is sent (generateLink only makes the token).
//
// The account is an ordinary customer account that is bound to the card, so prices, discount, minimum and RLS are those that are
// there for everybody. It is made at the first opening, the way rivhit-express makes one, with an address that nobody can write to or
// sign up with (the domain is reserved in `signup`). Its card is given by the database, one account for a card at a time.
//
// Logs: one JSON line per request, without the secret, a name, an address or a phone.

import { createClient, type SupabaseClient } from 'jsr:@supabase/supabase-js@2'
import { formatPhone, LOGIN_EMAIL_DOMAIN } from '../rivhit-express/lib.ts'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-region',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })

const TOKEN = /^[A-Za-z0-9_-]{32}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** While somebody else makes the account: it takes about a second. */
const WAIT_MS = 500, WAITS = 16

type Found = { link: string; card: number; name: string | null; city: string | null; phone: string | null; user: string | null }

const sha256 = async (s: string): Promise<string> =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, '0')).join('')

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405)
  const started = Date.now()
  const log = (f: Record<string, unknown>) => console.log(JSON.stringify({ evt: 'customer-link', ...f, ms: Date.now() - started }))
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } })

  /** An error of the database is never a yes. */
  async function rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
    const { data, error } = await admin.rpc(fn, args)
    if (error) throw new Error(`${fn}: ${error.code ?? 'failed'}`)
    return data as T
  }

  try {
    const body = (await req.json().catch(() => null)) as { token?: unknown; have?: unknown } | null
    const secret = body?.token, have = typeof body?.have === 'string' && UUID.test(body.have) ? body.have : null
    if (typeof secret !== 'string' || !TOKEN.test(secret)) return json({ status: 'gone' })

    // Who tries: only a mark of his address is kept, and it cannot be read back.
    const from = req.headers.get('cf-connecting-ip') || (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim()
    const found = await rpc<Found | { busy: true } | null>('customer_link_find', { p_hash: await sha256(secret), p_who: (await sha256(`${serviceKey}:${from}`)).slice(0, 24) })
    if (!found) { log({ status: 'gone' }); return json({ status: 'gone' }) }
    if ('busy' in found) { log({ status: 'busy' }); return json({ status: 'busy' }) }

    if (have && have !== found.user) { log({ status: 'other', link: found.link }); return json({ status: 'other', name: found.name ?? '' }) }
    if (have) {
      // Asked of Supabase Auth, which knows a session that was ended.
      const jwt = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '')
      if (jwt && (await admin.auth.getUser(jwt)).data?.user?.id === have) { log({ status: 'same', link: found.link }); return json({ status: 'same' }) }
    }

    const user = found.user ?? (await makeAccount(admin, rpc, found, log))
    const email = user && (await rpc<string | null>('customer_link_email', { p_link: found.link, p_user: user }))
    if (!user || !email) { log({ status: 'gone', link: found.link, at: 'account' }); return json({ status: 'gone' }) }

    const { data, error } = await admin.auth.admin.generateLink({ type: 'magiclink', email })
    if (error || !data?.properties?.hashed_token) throw new Error('generateLink: failed')
    // For an address without an account it would make one. Then it is not the one that was looked up.
    if (data.user?.id !== user) throw new Error('generateLink: another user')
    // The last look: somebody may have cancelled the link in this second. Then the token is dead.
    if (!(await rpc<boolean>('customer_link_ready', { p_link: found.link, p_user: user }))) { log({ status: 'gone', link: found.link, at: 'ready' }); return json({ status: 'gone' }) }
    log({ status: 'open', link: found.link, made: !found.user })
    return json({ status: 'open', token_hash: data.properties.hashed_token, type: data.properties.verification_type })
  } catch (e) {
    log({ status: 'error', where: String((e as Error)?.message ?? '').slice(0, 60) })
    return json({ error: 'try again' }, 500)
  }
})

/** The account of a card that has none. null = the link ended meanwhile. */
async function makeAccount(admin: SupabaseClient, rpc: <T>(fn: string, args: Record<string, unknown>) => Promise<T>, card: Found, log: (f: Record<string, unknown>) => void): Promise<string | null> {
  const lease = crypto.randomUUID()
  for (let i = 0; ; i++) {
    const r = await rpc<string>('customer_link_make', { p_link: card.link, p_token: lease })
    if (r === 'go') break
    if (r === 'gone') return null
    if (r === 'have') {
      const { data, error } = await admin.from('profiles').select('id').eq('rivhit_customer_id', card.card)
      if (error) throw new Error('profiles: failed')
      // Which of them it is, the database says: it answers with an address only for the right one.
      for (const p of data ?? []) if (await rpc<string | null>('customer_link_email', { p_link: card.link, p_user: p.id })) return p.id as string
      return null
    }
    if (i >= WAITS) throw new Error('customer_link_make: busy')
    await new Promise((ok) => setTimeout(ok, WAIT_MS))
  }

  const name = String(card.name ?? '').trim(), phone = formatPhone(card.phone) || String(card.phone ?? '').trim().slice(0, 30)
  const { data: made, error } = await admin.auth.admin.createUser({
    email: `link-${crypto.randomUUID()}@${LOGIN_EMAIL_DOMAIN}`,
    email_confirm: true,
    user_metadata: { full_name: name, business_name: name, phone },
    app_metadata: { link: { rivhit_id: card.card, at: new Date().toISOString() } },
  })
  if (error || !made?.user) throw new Error('createUser: failed')
  const id = made.user.id
  const { error: pErr } = await admin.from('profiles').upsert({ id, email: null, full_name: name, business_name: name, phone, city: String(card.city ?? '').trim() || null, role: 'customer' })
  let bound = false
  try { bound = !pErr && (await rpc<boolean>('customer_link_bind', { p_link: card.link, p_token: lease, p_user: id })) } finally {
    // An account that got no card holds nothing, but nobody needs it either.
    if (!bound) { const { error: dErr } = await admin.auth.admin.deleteUser(id); if (dErr) log({ status: 'left', id }) }
  }
  if (pErr) throw new Error('profiles: failed')
  // Somebody was faster (a manager linked an account by hand), or the link ended: once more from the start.
  return bound ? id : rpc<string>('customer_link_make', { p_link: card.link, p_token: lease }).then((r) => { if (r === 'gone') return null; throw new Error('customer_link_bind: refused') })
}
