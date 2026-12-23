import { SUPABASE_URL } from "../../lib/supabaseUrl";

// Static file telling a running page which build is live and which database it
// talks to (see AutoUpdate).
export const dynamic = "force-static";

export function GET() {
  return Response.json({ id: process.env.NEXT_PUBLIC_BUILD_ID ?? "dev", db: SUPABASE_URL }, { headers: { "Cache-Control": "no-store" } });
}
