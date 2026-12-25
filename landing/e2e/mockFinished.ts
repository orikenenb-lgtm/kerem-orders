import type { BrowserContext, Route } from "@playwright/test";
import type { Shop } from "./mockSupabase";

// Offline stand-in for everything behind "נגמר" (supabase/2026-12-finished-products.sql and the part of the edge function
// inventory-sync that takes a request to Rivhit). It answers like they do, with the same words, and keeps two books: the
// site's and Rivhit's. So a test can say what was WRITTEN, how often, and in which order.
//
// It is put on top of whatever is mocked already (mockSupabase, mockInventory, mockQuotes): the last one that was
// installed is asked first, and what is not about a move of these products goes on to the others.
//
//   const f = new Finished();
//   await mockSupabase(context, { rocket, shop: f.shop(newShop({ profile: … })) });
//   await mockFinished(context, f);

export type FinProduct = Shop["products"][number] & {
  rivhit_id: number | null; group_id: number; is_active: boolean; hidden_manually: boolean;
};
type Status = "pending" | "in_progress" | "done" | "failed" | "unknown" | "cancelled";
type Req = {
  id: string; product_id: string; status: Status; last_error: string | null; requested_at: number; finished_at: number | null; by: string | null;
  old_group_id: number | null; new_group_id: number | null; old_category: string | null; new_category: string | null;
  /** Rivhit's record as it was before the first Item.Update is kept: every later try is compared with it. */
  tried?: boolean;
  /** The run that took it died long ago. */
  dead?: boolean;
};
type Move = { product_id: string; from_group: number | null; from_category: string | null; to_group: number; to_category: string; at: number };
type Args = Record<string, unknown>;

const GROUPS: Record<string, number> = { "כדורים": 11, "רובים": 12, "הפתעות": 13, "מוצרי טליה מותגים": 14, "ניגמרים": 999 };
const uuid = (n: number, prefix: string) => `${prefix}-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const fin = (n: number, name: string, category: string, stock: number, more: Partial<FinProduct> = {}): FinProduct => ({
  id: uuid(n, "5555ffff"), rivhit_id: 7000 + n, name, category, group_id: GROUPS[category], price: 10 + n, sku: String(6900000000000 + n), barcode: "",
  picture_link: `https://api.rivhit.co.il/online/FileService.svc/getItemPic/1/fin${n}`, rotation_override: null, stock_quantity: stock, unit_name: "יחידה",
  display_qty: 1, display_name: "מארז", carton_qty: null, min_order_qty: 1, order_step: 1, sell_by: "unit",
  is_active: category !== "ניגמרים", hidden_manually: false, ...more,
});

const HOUR = 3_600_000;
const finished = (group: number | null, name: string | null) => group === 999 || /נ[י]?גמר/.test(name ?? "");
/** The database says no. */
class No extends Error {}

export class Finished {
  products: FinProduct[];
  requests: Req[] = [];
  moves: Move[] = [];
  /** Where each product stands in Rivhit, when that is not what the site thinks. */
  rivhit = new Map<string, number>();
  /** Every Item.Update: this many, and no more, were written into the books. */
  updates: { product: string; group: number }[] = [];
  /** How Rivhit takes the next ones. Nothing here: as it should be.
   *  silent = it does not answer the first question. refuses = it says no. mute = it takes the change, and its answer is lost. */
  rivhitWill: ("ok" | "silent" | "refuses" | "mute")[] = [];
  /** Somebody changed something else of these products in Rivhit, after the first try. */
  touched = new Set<string>();
  /** By the name of the call ("finished_request", "apply"): the server does it, and the phone never hears of it. */
  lost = new Map<string, number>();
  /** The same, but the line is cut before the server hears anything. */
  cut = new Map<string, number>();
  /** The answers of these calls wait. The server has done it already. */
  late: Record<string, Promise<void> | undefined> = {};
  /** Before the server does anything. */
  slow: Record<string, Promise<void> | undefined> = {};
  live = true;
  /** The file for the database was not run yet. */
  missing = false;
  /** This one is a manager in the shop's memory, and not any more in the database. */
  forbidden = false;
  /** Rivhit has it, and the row of the site could not be written. */
  siteStuck = false;
  /** What these cost in Rivhit now, when that is not what the site has. 0 = nothing: such a product is not sold. */
  priceInRivhit = new Map<string, number>();
  calls: { name: string; args: Args }[] = [];
  private no = 0;
  /** How many are at Rivhit at the same moment, at the most. */
  busiest = 0;
  private atRivhit = 0;

  constructor(products: FinProduct[]) { this.products = products.map((p) => ({ ...p })); }

  /** The shop as its customers see it: what is active, now. */
  shop(shop: Shop): Shop {
    const active = () => this.products.filter((p) => p.is_active);
    Object.defineProperty(shop, "products", { get: active });
    Object.defineProperty(shop, "categories", { get: () => [...new Set(active().map((p) => p.category))].map((category) => ({ category, n: active().filter((p) => p.category === category).length })) });
    return shop;
  }
  the = (id: string): FinProduct => this.products.find((p) => p.id === id)!;
  callsOf = (name: string) => this.calls.filter((c) => c.name === name);

  /** Moved in Rivhit by hand, `hours` ago. */
  movedInRivhit(id: string, from: string, hours: number): void {
    this.moves.push({ product_id: id, from_group: GROUPS[from], from_category: from, to_group: 999, to_category: "ניגמרים", at: Date.now() - hours * HOUR });
  }
  /** What a page that was closed in the middle left behind. */
  leftOver(id: string, status: Status, back = false, error: string | null = null): Req {
    const p = this.the(id), last = this.moves.filter((m) => m.product_id === id).at(-1);
    const to = back ? { g: last!.from_group!, c: last!.from_category! } : { g: 999, c: "ניגמרים" };
    const r: Req = { id: uuid(++this.no, "6666aaaa"), product_id: id, status, last_error: error, requested_at: Date.now() - 60_000, finished_at: status === "failed" ? Date.now() - 50_000 : null, by: "מנהלת בדיקה",
      old_group_id: p.group_id, new_group_id: to.g, old_category: p.category, new_category: to.c, tried: status === "unknown" };
    this.requests.push(r);
    return r;
  }
  /** Somebody is changing the name of this product, and that is not over. */
  renaming(id: string): void {
    this.requests.push({ id: uuid(++this.no, "6666aaaa"), product_id: id, status: "unknown", last_error: null, requested_at: Date.now(), finished_at: null, by: null, old_group_id: null, new_group_id: null, old_category: null, new_category: null });
  }

  // ------------------------------------------------------- the database ---

  request(id: string, back: boolean): string {
    if (this.forbidden) throw new No("להנהלה בלבד");
    const p = this.the(id);
    if (!p) throw new No("INV_NOT_FOUND");
    if (p.rivhit_id === null) throw new No("INV_PRODUCT_UNAVAILABLE");
    let to = { g: 999 as number | null, c: "ניגמרים" as string | null };
    if (back) {
      if (!finished(p.group_id, p.category)) throw new No("INV_NOT_FINISHED");
      const m = this.moves.filter((x) => x.product_id === id && x.to_group === p.group_id).at(-1);
      if (!m || m.from_group === null || finished(m.from_group, m.from_category)) throw new No("INV_NO_FORMER_GROUP");
      to = { g: m.from_group, c: m.from_category };
    } else if (finished(p.group_id, p.category)) throw new No("INV_ALREADY_FINISHED");
    const open = this.requests.find((r) => r.product_id === id && ["pending", "in_progress", "unknown"].includes(r.status));
    if (open) throw new No(`INV_EDIT_PENDING:${open.id}`);
    const r: Req = { id: uuid(++this.no, "6666aaaa"), product_id: id, status: "pending", last_error: null, requested_at: Date.now(), finished_at: null, by: "מנהלת בדיקה",
      old_group_id: p.group_id, new_group_id: to.g, old_category: p.category, new_category: to.c };
    this.requests.push(r);
    return r.id;
  }

  lists() {
    if (this.forbidden) throw new No("להנהלה בלבד");
    const shown = ({ id, name, sku, barcode, category, stock_quantity, picture_link, rotation_override, price }: FinProduct) => ({ id, name, sku, barcode, category, stock_quantity, picture_link, rotation_override, price });
    const moved = this.products.flatMap((p) => {
      const m = this.moves.filter((x) => x.product_id === p.id && x.to_group === 999 && x.at > Date.now() - 30 * 24 * HOUR).at(-1);
      if (!m || p.group_id !== m.to_group) return [];
      const by = this.requests.find((r) => r.product_id === p.id && r.new_group_id === 999 && r.status === "done" && Math.abs(m.at - r.finished_at!) < HOUR)?.by ?? null;
      return [{ ...shown(p), moved_at: new Date(m.at).toISOString(), from_group: m.from_group, from_category: m.from_category, hidden: p.hidden_manually, by, at: m.at }];
    }).sort((a, b) => b.at - a.at).slice(0, 60);
    const open = this.requests.filter((r) => r.new_group_id !== null && r.new_group_id !== r.old_group_id
      && (["pending", "in_progress", "unknown"].includes(r.status)
        || (r.status === "failed" && r.finished_at! > Date.now() - 24 * HOUR && !this.requests.some((l) => l.product_id === r.product_id && l.requested_at > r.requested_at))));
    return {
      likely: this.products.filter((p) => p.is_active && p.stock_quantity <= 0).sort((a, b) => a.stock_quantity - b.stock_quantity).map(shown),
      moved,
      open: open.map((r) => ({ id: r.id, status: r.dead ? "unknown" : r.status, last_error: r.last_error, back: !finished(r.new_group_id, r.new_category), product: shown(this.the(r.product_id)) })),
    };
  }

  // ------------------------------------------- the edge function, and Rivhit ---

  async apply(r: Req, meanwhile?: Promise<void>): Promise<{ status: number; body: Args }> {
    const refused = (status: number, error: string, message: string) => ({ status, body: { ok: false, error, message } });
    if (r.status !== "pending" && r.status !== "unknown" && !(r.status === "in_progress" && r.dead)) return refused(409, `INV_BAD_STATUS:${r.status}`, "המצב הנוכחי אינו מאפשר את הפעולה");
    const before = r.status === "pending" ? "pending" : "unknown", will = this.rivhitWill.shift() ?? "ok";
    Object.assign(r, { status: "in_progress", dead: false });
    this.busiest = Math.max(this.busiest, ++this.atRivhit);
    await meanwhile;
    this.atRivhit--;
    const end = (status: Status, error: string | null = null) => {
      Object.assign(r, { status, last_error: error, finished_at: status === "done" || status === "failed" ? Date.now() : null });
      return { status: 200, body: { ok: true, request_id: r.id, status, message: error ?? undefined, mode: this.live ? "live" : "simulation" } };
    };
    if (will === "silent") return end(before, "Item.List: timeout after 20000 ms");
    const p = this.the(r.product_id), now = this.rivhit.get(p.id) ?? p.group_id;
    if (before === "unknown" && r.tried && now !== r.new_group_id) return end("failed", "הפריט לא נמצא בקטגוריה המבוקשת. לא נשלח שוב");
    if (r.tried && this.touched.has(p.id)) return end("unknown", "שדות אחרים בפריט שונו ברווחית מאז הצילום (sale_nis) — לא נשלח עדכון");
    if (now !== r.new_group_id) {
      if (now !== r.old_group_id && !r.tried) return end("failed", "הפריט שונה ברווחית מאז הבקשה (category) — לא עודכן");
      r.tried = true;
      if (will === "refuses") return end("failed", "הפריט חסום לעדכון");
      if (this.live) { this.updates.push({ product: p.name, group: r.new_group_id! }); this.rivhit.set(p.id, r.new_group_id!); }
      if (will === "mute") return end("unknown", "Item.Update: timeout after 20000 ms");
    }
    if (!this.live) return end("done");
    if (this.siteStuck) return end("done", "עודכן ברווחית; העדכון באתר ייכנס בסנכרון הבא");
    this.moves.push({ product_id: p.id, from_group: p.group_id, from_category: p.category, to_group: r.new_group_id!, to_category: r.new_category!, at: Date.now() });
    const price = this.priceInRivhit.get(p.id) ?? p.price, notShown = r.new_group_id === 999 || price === p.price ? null
      : price ? "המחיר השתנה ברווחית. באתר הפריט יופיע בסנכרון הבא" : "אין לפריט שם או מחיר ברווחית, ולכן הוא לא מופיע באתר";
    Object.assign(p, { group_id: r.new_group_id, category: r.new_category, is_active: r.new_group_id !== 999 && !p.hidden_manually && !notShown });
    return end("done", notShown);
  }

  /** The search of the screen: PostgREST with one or=(…) for every word. */
  search(q: URLSearchParams): { rows: Args[]; total: number } {
    const like = (v: string) => new RegExp(`^${v.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/[%*]/g, ".*").replace(/_/g, ".")}$`, "is");
    let rows: FinProduct[] = this.products;
    for (const word of q.getAll("or")) {
      const any = word.slice(1, -1).split(",").map((c) => { const [k, , ...v] = c.split("."); return { k: k as "name" | "sku" | "barcode", re: like(v.join(".")) }; });
      rows = rows.filter((p) => any.some(({ k, re }) => re.test(p[k] ?? "")));
    }
    const sorted = [...rows].sort((a, b) => Number(b.is_active) - Number(a.is_active) || (a.name < b.name ? -1 : 1));
    return { rows: sorted.slice(0, Number(q.get("limit") ?? 1000)), total: rows.length };
  }
}

const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*", "access-control-expose-headers": "content-range" };

export async function mockFinished(context: BrowserContext, f: Finished): Promise<void> {
  /** One call: heard by the server or not, done, and its answer on its way back. */
  const call = async (route: Route, name: string, args: Args, does: () => { status: number; body: unknown; headers?: Record<string, string> } | Promise<{ status: number; body: unknown; headers?: Record<string, string> }>) => {
    const once = (m: Map<string, number>) => { const n = m.get(name) ?? 0; if (n) m.set(name, n - 1); return n > 0; };
    if (once(f.cut)) return route.abort("failed");
    f.calls.push({ name, args });
    await f.slow[name];
    let answer;
    try { answer = await does(); } catch (e) {
      if (!(e instanceof No)) throw e;
      answer = { status: 400, body: { code: "P0001", message: e.message, details: null, hint: null } };
    }
    const text = JSON.stringify(answer.body), { status, headers } = answer;
    if (once(f.lost)) return route.abort("failed").catch(() => undefined);
    await f.late[name];
    return route.fulfill({ status, contentType: "application/json", headers: { ...CORS, ...headers }, body: text }).catch(() => undefined); // the page may be gone by now
  };
  const args = (route: Route): Args => { try { return (route.request().postDataJSON() as Args) ?? {}; } catch { return {}; } };
  const gone = (name: string) => ({ status: 404, body: { code: "PGRST202", message: `Could not find the function public.${name} in the schema cache`, details: null, hint: null } });

  await context.route(/\/functions\/v1\/inventory-sync/, async (route) => {
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
    const body = args(route), r = body.action === "apply_item_edit" ? f.requests.find((x) => x.id === body.request_id) : undefined;
    if (!r) return route.fallback();
    return call(route, "apply", body, () => f.apply(r, f.slow.rivhit));
  });

  await context.route(/\/rest\/v1\/(rpc\/(finished_(request|products)|inv_close_item_edit)|product_edit_requests|products)(\?|$)/, async (route) => {
    const u = new URL(route.request().url()), path = u.pathname.split("/rest/v1/")[1], q = u.searchParams;
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
    if (path === "rpc/finished_request") {
      const a = args(route);
      return call(route, "finished_request", a, () => (f.missing ? gone("finished_request") : { status: 200, body: f.request(String(a.p_product_id), a.p_back === true) }));
    }
    if (path === "rpc/finished_products") return call(route, "finished_products", {}, () => (f.missing ? gone("finished_products") : { status: 200, body: f.lists() }));
    if (path === "rpc/inv_close_item_edit") {
      const a = args(route), r = f.requests.find((x) => x.id === a.p_request_id);
      if (!r) return route.fallback();
      return call(route, "inv_close_item_edit", a, () => {
        if (!["pending", "unknown", "failed"].includes(r.status)) throw new No(`INV_NOT_RESOLVABLE:${r.status}`);
        r.status = "cancelled";
        return { status: 200, body: null };
      });
    }
    if (path === "product_edit_requests") {
      const r = f.requests.find((x) => q.get("id") === `eq.${x.id}`);
      if (!r) return route.fallback();
      return call(route, "read", { id: r.id }, () => ({ status: 200, body: [Object.fromEntries((q.get("select") ?? "").split(",").map((c) => [c, (r as Args)[c] ?? null]))] }));
    }
    // products: only what the screens of a manager ask. The list of the shop is the shop's.
    const one = f.products.find((p) => q.get("id") === `eq.${p.id}`);
    if (one) return call(route, "product", { id: one.id }, () => ({ status: 200, body: [one] }));
    if (!q.has("or")) return route.fallback();
    return call(route, "search", { words: q.getAll("or") }, () => {
      const { rows, total } = f.search(q);
      return { status: 200, body: rows, headers: { "content-range": `0-${Math.max(0, rows.length - 1)}/${total}` } };
    });
  });
}
