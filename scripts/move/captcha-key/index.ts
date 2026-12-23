// TEMPORARY edge function for the move to Frankfurt, old project only
// (docs/performance/MOVE-TO-FRANKFURT.md). Switched off again after the move.
//
// Puts this project's own setting TURNSTILE_SECRET into its own vault. From there
// move.take_secrets() carries it to the new project, database to database, and
// public._get_turnstile_secret() hands it to signup and rivhit-express there.
//
// It answers only whether that worked: never the key, not even its length. Only
// whoever knows the secret of the cron jobs, which lives in the database, may ask.
// Needs captcha-key/store.sql, which is dropped right after the call.

import { createClient } from 'jsr:@supabase/supabase-js@2'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

Deno.serve(async (req) => {
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
  const { data: cron } = await admin.rpc('_get_inventory_cron_secret')
  if (typeof cron !== 'string' || cron.length < 20 || req.headers.get('x-inventory-cron') !== cron) return json({ error: 'forbidden' }, 403)
  const key = Deno.env.get('TURNSTILE_SECRET')
  if (!key) return json({ result: 'MISSING: this project has no TURNSTILE_SECRET' }, 404)
  const { error } = await admin.rpc('_move_store_captcha_key', { p_key: key })
  return error ? json({ result: 'FAILED', code: error.code ?? null }, 500) : json({ result: 'stored' })
})
