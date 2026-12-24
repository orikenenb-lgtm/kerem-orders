// What the phone asks the server for: the whole catalogue, and who the user is.
//
// One call each (supabase/2026-12-rocket.sql): app_bootstrap for a signed-in
// user, catalog_public_snapshot for the public pages. Where they are not
// installed, or ff_one_call is off, the calls of before give the same answer.
// Nothing here keeps state or decides when to ask: that is lib/catalogStore.ts.

import { featureFlags } from "./featureFlags";
import type { PriceOverrideRow } from "./pricing";
import { supabase, type Profile } from "./supabaseClient";
import { SUPABASE_KEY, SUPABASE_URL } from "./supabaseUrl";

/** What everybody may see of a product. */
export type Row = { id: string; name: string; category: string; picture_link: string; rotation_override: number | null };
/** One product with every field. null = this page does not get it (the price on
 *  /view, the codes on /prices), or the product has none. */
export type CatalogRow = Row & {
  price: number | null;
  sku: string | null;
  barcode: string | null;
  unit_name: string | null;
  display_qty: number | null;
  display_name: string | null;
  carton_qty: number | null;
  min_order_qty: number | null;
  order_step: number | null;
  sell_by: string | null;
};
export type Category = { category: string; n: number };
export type Settings = { min_order_total?: string; prices_include_vat?: string };
/** The products are in the server's order of names: never sort names here. */
export type Snapshot =
  | { version: string; unchanged: true }
  | { version: string; unchanged?: undefined; categories: Category[]; rows: CatalogRow[] };

export type MemberAnswer = {
  uid: string;
  /** null = he has no profile row. Never null because of an error. */
  profile: Profile | null;
  /** The raw answers of my_staff_access() and my_quote_access().
   *  undefined = not known this time: keep what was known. */
  staff: unknown;
  quotes: unknown;
  settings: Settings | undefined;
  overrides: PriceOverrideRow[];
  snapshot: Snapshot;
};
export type PublicAnswer = { settings: Settings | undefined; snapshot: Snapshot };

/** none = no answer: try again later. token = the server does not accept the
 *  token. closed = the price list is not open to this visitor. */
export type Answer<T> = { ok: true; data: T } | { ok: false; why: "none" | "token" | "closed" };

const COLUMNS =
  "id,name,price,sku,barcode,category,picture_link,rotation_override,unit_name,display_qty,display_name,carton_qty,min_order_qty,order_step,sell_by";

// ------------------------------------------------- are they installed? ---

const MISSING_KEY = "kt_norpc";
const MISSING_MS = 10 * 60_000;
let missingSince = 0;

function installed(): boolean {
  if (!featureFlags.ff_one_call) return false;
  try { missingSince = Number(window.localStorage.getItem(MISSING_KEY)) || missingSince; } catch { /* storage blocked: this page remembers */ }
  const age = Date.now() - missingSince;
  return !(age >= 0 && age < MISSING_MS);
}
function noteMissing(): void {
  missingSince = Date.now();
  try { window.localStorage.setItem(MISSING_KEY, String(missingSince)); } catch { /* as above */ }
}

// --------------------------------------------------------- one request ---

type Raw = { data: unknown; error: { code?: string } | null; status: number };

/** Not through supabase-js: there every request waits while an old token is being
 *  renewed, also the public ones, and also when the network has swallowed the
 *  renewal. `token` null = as a guest. Always POST to the bare address: the
 *  browser asks the server for permission once per address (CORS). */
async function rpc(name: string, args: Record<string, unknown>, token: string | null, signal: AbortSignal, begun?: () => void): Promise<Raw> {
  try {
    // The page may have asked this already, while the code was on its way (app/components/EarlyPrices.tsx). Once.
    const page = globalThis as { ktPrices?: Promise<Response> };
    const early = args.p_prices === true && args.p_have === null && !token ? page.ktPrices : undefined;
    if (early) page.ktPrices = undefined;
    const r = await (early ?? fetch(`${SUPABASE_URL}/rest/v1/rpc/${name}`, {
      method: "POST", signal, body: JSON.stringify(args),
      headers: { apikey: SUPABASE_KEY, "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    }));
    begun?.();
    const body = (await r.json()) as unknown;
    return r.ok ? { data: body, error: null, status: r.status } : { data: null, error: isObject(body) ? body : {}, status: r.status };
  } catch {
    return { data: null, error: {}, status: 0 };
  }
}

/** Why a request failed. "missing" = the function is not there, or does not
 *  work: the old calls may still answer. */
function reason(r: Raw): "none" | "token" | "denied" | "missing" {
  const code = r.error?.code ?? "";
  if (r.status === 401) return "token";
  if (code === "42501") return "denied";
  // No answer at all, too many requests, or the server is not feeling well.
  if (r.status === 0 || r.status === 429 || (r.status >= 500 && (!code || code.startsWith("PGRST0")))) return "none";
  return "missing";
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown): string | null => (typeof v === "string" ? v : null);
const num = (v: unknown): number | null => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

/** Any row of the server → a row with every field. */
export function toRow(r: Record<string, unknown>): CatalogRow {
  return {
    id: String(r.id), name: text(r.name) ?? "", category: text(r.category) ?? "", picture_link: text(r.picture_link) ?? "",
    rotation_override: num(r.rotation_override), price: num(r.price), sku: text(r.sku), barcode: text(r.barcode), unit_name: text(r.unit_name),
    display_qty: num(r.display_qty), display_name: text(r.display_name), carton_qty: num(r.carton_qty), min_order_qty: num(r.min_order_qty),
    order_step: num(r.order_step), sell_by: text(r.sell_by),
  };
}
/** Only what the screens use: the row also has his address and tax number, and
 *  the answer is kept on the phone. */
export const toProfile = (p: Record<string, unknown>): Profile => ({
  id: String(p.id), email: text(p.email) ?? "", full_name: text(p.full_name) ?? "", business_name: text(p.business_name) ?? "", phone: text(p.phone) ?? "",
  role: p.role as Profile["role"], discount_percent: num(p.discount_percent), max_discount_percent: num(p.max_discount_percent),
});
const toCategories = (v: unknown[]): Category[] =>
  v.filter(isObject).map((c) => ({ category: String(c.category ?? ""), n: Number(c.n) || 0 }));

/** The catalogue part of an answer, or null when it is not one. */
function toSnapshot(v: unknown): Snapshot | null {
  if (!isObject(v) || typeof v.version !== "string" || !v.version) return null;
  if (v.unchanged === true) return { version: v.version, unchanged: true };
  if (!Array.isArray(v.products) || !Array.isArray(v.categories)) return null;
  return { version: v.version, categories: toCategories(v.categories), rows: v.products.filter(isObject).map(toRow) };
}
function toSettings(v: unknown): Settings {
  const s: Settings = {};
  if (!isObject(v)) return s;
  if (typeof v.min_order_total === "string") s.min_order_total = v.min_order_total;
  if (typeof v.prices_include_vat === "string") s.prices_include_vat = v.prices_include_vat;
  return s;
}
const settingsOf = (rows: unknown): Settings =>
  toSettings(Object.fromEntries((Array.isArray(rows) ? rows : []).filter(isObject).map((r) => [String(r.key), r.value])));

/** A version for an answer of the old calls, which have none. */
const ownVersion = () => `old:${Date.now()}`;

// -------------------------------------------------------- signed in ------

/** Everything about `uid`, whose token this is, and his catalogue. `have` = the
 *  version of the rows already here; the same version comes back without rows. */
export async function askMember(uid: string, token: string, have: string | null, signal: AbortSignal, begun?: () => void): Promise<Answer<MemberAnswer>> {
  if (installed()) {
    const r = await rpc("app_bootstrap", { p_have: have }, token, signal, begun);
    const d = r.data;
    const snapshot = isObject(d) ? toSnapshot(d.catalog) : null;
    // An answer about somebody else belongs to a token that changed on the way.
    if (isObject(d) && snapshot && d.uid !== uid) return { ok: false, why: "none" };
    if (isObject(d) && snapshot && (d.profile === null || isObject(d.profile)) && Array.isArray(d.price_overrides)) {
      return {
        ok: true,
        data: {
          uid, profile: d.profile && toProfile(d.profile), staff: d.staff, quotes: d.quotes ?? null, settings: toSettings(d.settings),
          overrides: d.price_overrides as PriceOverrideRow[], snapshot,
        },
      };
    }
    const why = r.error ? reason(r) : "missing";
    if (why === "none" || why === "token") return { ok: false, why };
    noteMissing();
  }
  return askMemberOld(uid, signal);
}

async function allRows(signal: AbortSignal): Promise<Raw> {
  const out: unknown[] = [];
  for (let from = 0; ; from += 1000) {
    const r: Raw = await supabase.from("products").select(COLUMNS).eq("is_active", true).order("name").order("id").range(from, from + 999).abortSignal(signal);
    if (r.error || !Array.isArray(r.data)) return r;
    out.push(...r.data);
    if (r.data.length < 1000) return { ...r, data: out };
  }
}

async function askMemberOld(uid: string, signal: AbortSignal): Promise<Answer<MemberAnswer>> {
  const [profile, staff, quotes, overrides, settings, categories, products]: Raw[] = await Promise.all([
    supabase.from("profiles").select("*").eq("id", uid).abortSignal(signal).maybeSingle(),
    supabase.rpc("my_staff_access").abortSignal(signal),
    featureFlags.ff_quotes ? supabase.rpc("my_quote_access").abortSignal(signal) : { data: null, error: null, status: 200 },
    supabase.from("price_overrides").select("product_id,user_id,price").or(`user_id.is.null,user_id.eq.${uid}`).abortSignal(signal),
    supabase.from("site_settings").select("key,value").in("key", ["min_order_total", "prices_include_vat"]).abortSignal(signal),
    supabase.rpc("catalog_categories").abortSignal(signal),
    allRows(signal),
  ]);
  // Without these four the screen would show a wrong price or a wrong person.
  for (const r of [profile, overrides, categories, products]) {
    if (r.error) return { ok: false, why: reason(r) === "token" ? "token" : "none" };
  }
  return {
    ok: true,
    data: {
      uid,
      profile: isObject(profile.data) ? toProfile(profile.data) : null,
      staff: staff.error ? undefined : staff.data,
      // The function does not exist on an old database: nobody has access.
      quotes: quotes.error ? (reason(quotes) === "missing" ? null : undefined) : quotes.data ?? null,
      settings: settings.error ? undefined : settingsOf(settings.data),
      overrides: (overrides.data as PriceOverrideRow[] | null) ?? [],
      snapshot: {
        version: ownVersion(),
        categories: toCategories((categories.data as unknown[] | null) ?? []),
        rows: ((products.data as unknown[] | null) ?? []).filter(isObject).map(toRow),
      },
    },
  };
}

// ------------------------------------------------------- public pages ----

/** Only for a database without the new functions, where it takes many calls.
 *  absent: resolves when the build did not find them either, so nobody waits for
 *  the server to say so. onPart: the products so far. */
export type Meanwhile = { absent?: Promise<void>; onPart?: (rows: CatalogRow[]) => void; begun?: () => void };

/** The catalogue of /view and the home page, or with prices for /prices. The
 *  token matters only for the prices: they may be closed for guests alone. */
export async function askPublic(prices: boolean, token: string | null, have: string | null, signal: AbortSignal, { absent, onPart, begun }: Meanwhile = {}): Promise<Answer<PublicAnswer>> {
  if (installed()) {
    const asked = rpc("catalog_public_snapshot", { p_prices: prices, p_have: have }, token, signal, begun);
    const r: Raw = await (absent ? Promise.race([asked, absent.then((): Raw => ({ data: null, error: null, status: 404 }))]) : asked);
    const snapshot = toSnapshot(r.data);
    if (snapshot) return { ok: true, data: { settings: toSettings((r.data as Record<string, unknown>).settings), snapshot } };
    const denied = r.error?.code === "42501";
    if (denied && prices) return { ok: false, why: "closed" };
    const why = r.error && !denied ? reason(r) : "missing";
    if (why === "none" || why === "token") return { ok: false, why };
    noteMissing();
  }
  return askPublicOld(prices, signal, onPart);
}

async function askPublicOld(prices: boolean, signal: AbortSignal, onPart: Meanwhile["onPart"]): Promise<Answer<PublicAnswer>> {
  const name = prices ? "catalog_public_prices" : "catalog_public";
  const PAGE = 60; // the functions send no more at once
  const page = (off: number): PromiseLike<Raw> => supabase.rpc(name, { q: null, cat: "all", lim: PAGE, off }).abortSignal(signal);
  const [first, categories, settings]: Raw[] = await Promise.all([
    page(0),
    supabase.rpc("catalog_public_categories").abortSignal(signal),
    supabase.from("site_settings").select("key,value").in("key", ["min_order_total", "prices_include_vat"]).abortSignal(signal),
  ]);
  if (first.error?.code === "42501" && prices) return { ok: false, why: "closed" };
  if (first.error || categories.error) return { ok: false, why: "none" };
  const pages: unknown[][] = [(first.data as unknown[] | null) ?? []];
  const total = Number((pages[0][0] as { total?: unknown } | undefined)?.total) || pages[0].length;
  // Equal names may change places between two pages: one row twice, never a wrong one.
  const rows = () => [...new Map(pages.flat().filter(isObject).map((r) => [String(r.id), toRow(r)])).values()];
  for (let off = PAGE; off < total; off += PAGE * 4) {
    onPart?.(rows());
    const offs = [0, 1, 2, 3].map((i) => off + i * PAGE).filter((o) => o < total);
    for (const r of await Promise.all(offs.map(page))) {
      if (r.error) return { ok: false, why: "none" };
      pages.push((r.data as unknown[] | null) ?? []);
    }
  }
  return {
    ok: true,
    data: {
      settings: settings.error ? undefined : settingsOf(settings.data),
      snapshot: { version: ownVersion(), categories: toCategories((categories.data as unknown[] | null) ?? []), rows: rows() },
    },
  };
}
