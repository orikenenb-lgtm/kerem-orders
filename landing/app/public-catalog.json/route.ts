// Every public product in one static file on the CDN: what /view shows (name,
// photo, category), for a phone that visits for the first time. Never a price:
// a .json file cannot say noindex, and prices are always asked from the server.
// lib/catalogStore.ts reads it with ?b=<build id>.
import { getFirstScreen } from "../../lib/publicProducts";

export const dynamic = "force-static";

export async function GET() {
  return Response.json(await getFirstScreen(Infinity));
}
