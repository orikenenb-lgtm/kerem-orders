// TEMPORARY edge function for the move to Frankfurt
// (docs/performance/MOVE-TO-FRANKFURT.md). Switched off again after the move.
//
// POST {files: [{bucket, file}]}   sent by move.copy_files() in the database.
//   Fetches each file from the public address of the other project, puts it in
//   the same bucket under the same name here, reads it back and compares.
// GET   which settings of the edge functions exist in this project. Of a secret
//   it says only whether it is there: some of them cannot be read back, so one
//   that was forgotten would only show when a customer signs up.
//
// verify_jwt is off. Nobody can do harm with it: it copies our own public files
// to where they belong, and nothing else.

const PROJECTS = ['mcdchalyzeqjkkgfeznd', 'vpfyrbkczmdkbzezwwpb']
const SECRETS = ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_PUBLISHABLE_KEYS', 'SUPABASE_SECRET_KEYS', 'TURNSTILE_SECRET']
const SWITCHES = ['TURNSTILE_ENV', 'INVENTORY_RIVHIT_MODE', 'INVENTORY_SYNC_BUDGET_MS', 'QUOTES_RIVHIT_WRITES']
const MAX_FILES = 50

const here = Deno.env.get('SUPABASE_URL') ?? ''
const there = `https://${PROJECTS.find((ref) => !here.includes(ref))}.supabase.co`
// A new project may have no service_role key any more, only the new kind.
const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') || '{}').default || ''

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const sha256 = async (bytes: BufferSource) => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)).join()

async function copy(bucket: string, file: string): Promise<string> {
  const parts = [bucket, ...file.split('/')]
  if (parts.some((p) => p === '' || p === '.' || p === '..')) return 'refused: not a file name'
  const path = parts.map(encodeURIComponent).join('/')

  const from = await fetch(`${there}/storage/v1/object/public/${path}`)
  if (!from.ok) return `FAILED: the other project answered ${from.status}`
  const bytes = await from.arrayBuffer()

  const put = await fetch(`${here}/storage/v1/object/${path}`, {
    method: 'POST',
    headers: {
      apikey: key, Authorization: `Bearer ${key}`, 'x-upsert': 'true',
      'Content-Type': from.headers.get('content-type') ?? 'application/octet-stream',
      'Cache-Control': from.headers.get('cache-control') ?? 'max-age=3600',
    },
    body: bytes,
  })
  if (!put.ok) return `FAILED: this project answered ${put.status} ${(await put.text()).slice(0, 200)}`

  const back = await fetch(`${here}/storage/v1/object/public/${path}?check=${Date.now()}`)
  if (!back.ok || await sha256(await back.arrayBuffer()) !== await sha256(bytes)) return 'FAILED: not the same file when read back'
  return `the same, ${bytes.byteLength} bytes`
}

Deno.serve(async (req) => {
  if (req.method === 'GET') {
    return json({
      project: here,
      secrets: Object.fromEntries(SECRETS.map((name) => [name, Deno.env.get(name) ? 'there' : 'MISSING'])),
      switches: Object.fromEntries(SWITCHES.map((name) => [name, Deno.env.get(name) ?? '(not set)'])),
    })
  }
  const body = await req.json().catch(() => null) as { files?: { bucket?: unknown; file?: unknown }[] } | null
  if (!Array.isArray(body?.files) || body.files.length > MAX_FILES) return json({ error: `files: a list of at most ${MAX_FILES}` }, 400)
  const files = []
  for (const f of body.files) {
    const ok = typeof f?.bucket === 'string' && typeof f?.file === 'string'
    files.push({ file: f?.file ?? null, result: ok ? await copy(f.bucket as string, f.file as string).catch((e) => `FAILED: ${(e as Error).message}`) : 'refused: not a file name' })
  }
  return json({ files })
})
