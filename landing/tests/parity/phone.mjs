// A phone and a server for the unit tests of the identity and the catalogue.
//
// Only what is outside our code is pretend: localStorage, IndexedDB, the tabs of
// the browser, the network and the clock. The modules of lib/ are the real ones,
// all of them, and so is supabase-js. Time stands still until advance() is called.
import { mock } from "node:test";
import { loadTs } from "./load-ts.mjs";

process.removeAllListeners("warning"); // "MockTimers is experimental", in every run
const { warn } = console; // several tabs in one process: the library cannot know that it is on purpose
console.warn = (...a) => { if (!/Multiple GoTrueClient|AuthRetryableFetchError/.test(String(a[0]))) warn(...a); };
mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: Date.parse("2026-12-23T10:00:00Z") });
const settle = () => new Promise((ok) => { setImmediate(ok); });
/** Lets the time pass, and everything that happens in it happen. */
export async function advance(ms, step = Math.max(10, Math.min(1000, ms / 200))) {
  for (let t = 0; t < ms; t += step) {
    await settle();
    mock.timers.tick(Math.min(step, ms - t));
  }
  for (let i = 0; i < 5; i++) await settle();
}
export const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
/** The phone is closed: nothing runs, only the clock goes on. */
export function later(ms) { mock.timers.setTime(Date.now() + ms); }

// ----------------------------------------------------------------- the server --

const person = (n, role, more = {}) => ({
  id: `00000000-0000-4000-8000-00000000000${n}`, email: `p${n}@test.invalid`, full_name: `אדם ${n}`, business_name: `עסק ${n}`, phone: `050-000000${n}`,
  role, discount_percent: 0, max_discount_percent: 15, vat_number: "סודי", city: "חיפה", ...more,
});
const row = (id, name, price, category = "כדורים", more = {}) => ({
  id, name, price, category, picture_link: `https://x.test/${id}`, rotation_override: null, sku: `s${id}`, barcode: "", unit_name: "יחידה", display_qty: 1, display_name: "מארז",
  carton_qty: null, min_order_qty: 1, order_step: 1, sell_by: "unit", stock_quantity: 9, is_active: true, ...more,
});
const pick = (o, keys) => Object.fromEntries(keys.split(",").map((k) => [k, o[k] ?? null]));
const PROFILE = "id,email,full_name,business_name,phone,role,discount_percent,max_discount_percent";
const GUEST = "id,name,category,picture_link,rotation_override";
const MEMBER = `${GUEST},price,sku,barcode,unit_name,display_qty,display_name,carton_qty,min_order_qty,order_step,sell_by`;

export function newServer(more = {}) {
  const s = {
    people: { dana: person(1, "customer", { discount_percent: 10 }), avi: person(2, "manager"), gil: person(3, "agent"), noa: person(4, "customer") },
    products: [row("a", "אוטו", 10), row("b", "בובה", 20, "בובות"), row("c", "כדור", 30)],
    overrides: [], settings: { min_order_total: "3500" }, staff: {}, quotes: {},
    /** The functions of supabase/2026-12-rocket.sql are there. */
    installed: true, quotesInstalled: true,
    /** true = the price list is open to nobody. "guests" = only to people who are signed in. */
    pricesClosed: false,
    /** No network: every request fails. slow: how long an answer takes. slower: the same for one name.
     *  body: how long the text of an answer takes after its beginning. */
    offline: false, slow: 100, slower: {}, body: 0, tokenLife: 3600,
    /** name → what it answers instead ({status, body}), or "hang". */
    instead: {},
    calls: [], dead: new Set(), n: 0,
    /** Every refresh token that is still good on the server, and which sign-in it goes back to. */
    sessions: new Map(), family: new Map(),
    file: null, // /public-catalog.json
    ...more,
  };
  const byId = (id) => Object.values(s.people).find((p) => p.id === id);
  s.newSession = (who, life = s.tokenLife, family = s.n + 1) => {
    const p = s.people[who], n = ++s.n;
    const at = Math.floor(Date.now() / 1000) + life;
    const session = {
      access_token: `access-${p.id}-${at}-${n}`, refresh_token: `refresh-${p.id}-${n}`, token_type: "bearer", expires_in: life, expires_at: at,
      user: { id: p.id, email: p.email, aud: "authenticated", role: "authenticated", app_metadata: {}, user_metadata: { full_name: p.full_name, phone: p.phone } },
    };
    s.sessions.set(session.refresh_token, p.id);
    s.family.set(session.refresh_token, family);
    return session;
  };
  const uidOf = (authorization) => {
    const m = /^Bearer access-(.{36})-(\d+)-/.exec(authorization ?? "");
    if (!m) return null;
    return Number(m[2]) * 1000 > Date.now() ? m[1] : "expired";
  };
  const active = () => s.products.filter((p) => p.is_active).sort((x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : x.id < y.id ? -1 : 1));
  const categories = () => { const n = {}; for (const p of active()) n[p.category] = (n[p.category] ?? 0) + 1; return Object.entries(n).map(([category, k]) => ({ category, n: k })); };
  const snapshot = (products, have) => {
    const text = JSON.stringify([products, categories()]);
    let h = 7; for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) >>> 0;
    return have === `v${h}` ? { version: `v${h}`, unchanged: true } : { version: `v${h}`, categories: categories(), products };
  };
  const NONE = { level: null, view: false };
  const ok = (body, status = 200) => ({ status, body });
  const no = (status, code, message) => ({ status, body: { code, message, details: null, hint: null } });
  const missing = (name) => no(404, "PGRST202", `Could not find the function public.${name} in the schema cache`);
  const publicPrice = (p) => s.overrides.find((o) => o.product_id === p.id && o.user_id === null)?.price ?? p.price;
  const closed = (uid) => s.pricesClosed === true || (s.pricesClosed === "guests" && !uid);
  const refused = (uid) => (uid ? no(403, "42501", "permission denied") : no(401, "42501", "permission denied"));

  function rest(name, uid, args, url) {
    const own = s.overrides.filter((o) => o.user_id === null || o.user_id === uid);
    switch (name) {
      case "app_bootstrap":
        if (!s.installed) return missing(name);
        if (!uid) return refused(uid);
        return ok({ uid, profile: byId(uid) ? pick(byId(uid), PROFILE) : null, staff: s.staff[uid] ?? NONE, quotes: s.quotesInstalled ? s.quotes[uid] ?? NONE : null, settings: { ...s.settings },
          price_overrides: own, catalog: snapshot(active().map((p) => pick(p, MEMBER)), args.p_have) });
      case "catalog_public_snapshot":
        if (!s.installed) return missing(name);
        if (args.p_prices && closed(uid)) return refused(uid);
        return ok({ settings: { ...s.settings }, ...snapshot(active().map((p) => ({ ...pick(p, GUEST), ...(args.p_prices ? { price: publicPrice(p) } : {}) })), args.p_have) });
      case "catalog_public": case "catalog_public_prices": {
        if (name.endsWith("prices") && closed(uid)) return refused(uid);
        const all = active();
        return ok(all.slice(args.off, args.off + Math.min(args.lim, 60)).map((p) => ({ ...pick(p, GUEST), in_stock: true, rank: 1, total: all.length, ...(name.endsWith("prices") ? { price: publicPrice(p) } : {}) })));
      }
      case "catalog_public_categories": return ok(categories());
      case "catalog_categories": return uid ? ok(categories()) : refused(uid);
      case "my_staff_access": return uid ? ok(s.staff[uid] ?? NONE) : refused(uid);
      case "my_quote_access": return !s.quotesInstalled ? missing(name) : uid ? ok(s.quotes[uid] ?? NONE) : refused(uid);
      case "profiles": {
        if (!uid) return refused(uid);
        if (args.id) { if (!byId(uid)) s.people[`made${uid}`] = { ...person(9, "customer"), ...args }; return ok([byId(uid)]); }
        return ok(byId(uid) ? [byId(uid)] : []);
      }
      case "price_overrides": return uid ? ok(byId(uid)?.role === "manager" && !url.searchParams.get("or") ? s.overrides : own) : refused(uid);
      case "site_settings": return ok(Object.entries(s.settings).map(([key, value]) => ({ key, value })));
      case "products": { const from = Number(url.searchParams.get("offset") ?? 0); return ok(active().slice(from, from + 1000).map((p) => pick(p, MEMBER))); }
      default: return missing(name);
    }
  }
  s.fetch = async (input, init = {}) => {
    const url = new URL(String(input), "https://site.test");
    const name = url.pathname.split("/").pop();
    const headers = new Headers(init.headers);
    const args = init.body ? JSON.parse(init.body) : {};
    const what = url.pathname.startsWith("/auth/") ? `auth:${url.searchParams.get("grant_type") ?? name}` : name;
    s.calls.push({ what, args, at: Date.now(), uid: uidOf(headers.get("authorization")) });
    const wait = s.instead[what] === "hang" ? 1e9 : s.slower[what] ?? s.slow;
    await new Promise((done, fail) => {
      const t = setTimeout(done, wait);
      const stop = () => { clearTimeout(t); fail(Object.assign(new Error("aborted"), { name: "AbortError" })); };
      if (init.signal?.aborted) stop();
      init.signal?.addEventListener("abort", stop);
    });
    if (s.offline) throw new TypeError("Failed to fetch");
    let a;
    const uid = uidOf(headers.get("authorization"));
    if (s.instead[what]) a = s.instead[what];
    else if (what === "auth:refresh_token") {
      const him = s.sessions.get(args.refresh_token);
      a = him ? ok(s.newSession(Object.keys(s.people).find((k) => s.people[k].id === him), undefined, s.family.get(args.refresh_token))) : { status: 400, body: { code: "refresh_token_not_found", error_code: "refresh_token_not_found", msg: "Invalid Refresh Token" } };
    } else if (what === "auth:password") {
      const who = Object.keys(s.people).find((k) => s.people[k].email === args.email);
      a = who ? ok(s.newSession(who)) : { status: 400, body: { error_code: "invalid_credentials", msg: "Invalid login credentials" } };
    } else if (what === "auth:logout") {
      const n = /-(\d+)$/.exec(headers.get("authorization") ?? "")?.[1], his = s.family.get(`refresh-${uid}-${n}`);
      for (const [t, id] of s.sessions) if (id === uid && (url.searchParams.get("scope") !== "local" || s.family.get(t) === his)) s.sessions.delete(t);
      a = ok({}, uid && uid !== "expired" ? 200 : 403);
    } else if (what === "auth:user") a = ok({ id: uid, email: byId(uid)?.email ?? "new@test.invalid", user_metadata: { full_name: "חדש", phone: "050-9" } });
    else if (name === "public-catalog.json") a = s.file ? ok(s.file) : { status: 404, body: {} };
    else a = uid === "expired" ? no(401, "PGRST303", "JWT expired") : rest(name, uid, args, url);
    const text = JSON.stringify(a.body);
    const slowly = (ms) => new ReadableStream({
      start(c) {
        const t = setTimeout(() => { c.enqueue(new TextEncoder().encode(text)); c.close(); }, ms);
        init.signal?.addEventListener("abort", () => { clearTimeout(t); c.error(Object.assign(new Error("aborted"), { name: "AbortError" })); });
      },
    });
    return new Response(s.body ? slowly(s.body) : text, { status: a.status, headers: { "content-type": "application/json" } });
  };
  s.count = (what) => s.calls.filter((c) => c.what === what).length;
  /** The static file of the build, as it was at this moment. */
  s.build = (version = null) => { s.file = { rows: active().map((p) => pick(p, GUEST)), categories: categories(), total: active().length, version, builtAt: Date.now(), settings: { ...s.settings } }; return s.file; };
  return s;
}

// ------------------------------------------------------------------ the phone --

class FakeStorage {
  constructor(phone, shared) { Object.defineProperties(this, { phone: { value: phone }, shared: { value: shared }, tab: { value: null, writable: true } }); }
  check() { if (this.phone.storageBlocked) throw new Error("SecurityError"); }
  getItem(k) { this.check(); return Object.prototype.hasOwnProperty.call(this, k) ? this[k] : null; }
  setItem(k, v) { this.check(); if (this.phone.storageFull) throw new Error("QuotaExceededError"); this[k] = String(v); this.tell(k, String(v)); }
  removeItem(k) { this.check(); if (!(k in this)) return; delete this[k]; this.tell(k, null); }
  key(i) { return Object.keys(this)[i] ?? null; }
  get length() { return Object.keys(this).length; }
  /** Like a browser: every other tab hears of it a moment later. */
  tell(key, newValue) {
    if (!this.shared) return;
    const from = this.phone.active;
    for (const tab of this.phone.tabs) if (tab !== from) setTimeout(() => tab.fire("storage", { key, newValue }), 1);
  }
}

/** One table of one database, as much of IndexedDB as lib/kv.ts uses. */
function fakeIndexedDB(phone) {
  const soon = (f) => setTimeout(f, 1);
  return {
    open() {
      if (phone.idb === "throws") throw new Error("SecurityError");
      const r = {};
      if (phone.idb === "hangs") return r;
      soon(() => {
        if (phone.idb === "fails") { r.onerror?.(); return; }
        r.result = {
          createObjectStore() {}, close() {},
          transaction() {
            if (phone.idb === "dies") { phone.idb = "ok"; throw new Error("InvalidStateError: the connection is closing"); }
            const t = {}; let open = 0;
            const run = (f) => {
              const q = {}; open++;
              soon(() => { q.result = f(); q.onsuccess?.(); if (--open === 0) { if (phone.idb === "full") t.onabort?.(); else t.oncomplete?.(); } });
              return q;
            };
            t.objectStore = () => ({
              get: (k) => run(() => structuredClone(phone.kv.get(k))), getAllKeys: () => run(() => [...phone.kv.keys()]),
              put: (v, k) => { const copy = structuredClone(v); return run(() => { if (phone.idb !== "full") phone.kv.set(k, copy); }); }, delete: (k) => run(() => phone.kv.delete(k)),
            });
            return t;
          },
        };
        r.onsuccess?.();
      });
      return r;
    },
  };
}

const phones = [];
export function newPhone(server) {
  for (const old of phones) for (const tab of [...old.tabs]) tab.close?.();
  const phone = { server, kv: new Map(), tabs: [], active: null, storageBlocked: false, storageFull: false, idb: "ok" };
  phones.push(phone);
  phone.localStorage = new FakeStorage(phone, true);
  const channels = new Set();

  /** Opens a page of the site in a new tab. `flags`: other than in lib/featureFlags.ts. */
  phone.open = async (path = "/catalog/", { session = new FakeStorage(phone, false), flags } = {}) => {
    const events = {};
    const on = (type, f) => { (events[type] ??= new Set()).add(f); };
    const tab = { closed: false, fire(type, e = {}) { if (!tab.closed) { const was = phone.active; phone.active = tab; for (const f of events[type] ?? []) f(e); phone.active = was; } } };
    const doc = { visibilityState: "visible", addEventListener: on, removeEventListener() {} };
    class Channel {
      constructor(name) { this.name = name; this.tab = tab; channels.add(this); }
      addEventListener(_, f) { this.onmessage = f; }
      postMessage(data) { for (const c of channels) if (c !== this && c.name === this.name && !c.tab.closed) setTimeout(() => { if (!c.tab.closed) c.onmessage?.({ data: structuredClone(data) }); }, 1); }
      close() { channels.delete(this); }
    }
    const win = {
      get localStorage() { if (phone.storageBlocked) throw new Error("SecurityError"); return phone.localStorage; },
      get sessionStorage() { if (phone.storageBlocked) throw new Error("SecurityError"); return session; },
      indexedDB: fakeIndexedDB(phone), location: { pathname: path, href: `https://site.test${path}` }, addEventListener: on, removeEventListener() {}, setTimeout: (f, ms) => setTimeout(f, ms), document: doc,
    };
    // supabase-js looks at the global names; our modules get the ones of their tab.
    const names = { window: win, document: doc, BroadcastChannel: Channel, fetch: (...a) => (tab.closed ? new Promise(() => {}) : server.fetch(...a)) };
    Object.assign(globalThis, names);
    // It tries once per process whether it can write; a full storage is a no.
    Object.defineProperty(globalThis, "localStorage", { configurable: true, get: () => { if (phone.storageFull) throw new Error("full"); return win.localStorage; } });
    const id = `ktTab${phone.tabs.length}_${Math.random().toString(36).slice(2)}`;
    globalThis[id] = names;
    phone.tabs.push(tab);
    phone.active = tab;
    const { featureFlags } = await loadTs("featureFlags");
    const fakes = flags ? { "./featureFlags": `export const featureFlags = ${JSON.stringify({ ...featureFlags, ...flags })};` } : {};
    const lib = await loadTs("page", fakes, `const { window, document, BroadcastChannel, fetch } = globalThis.${id};`,
      ["identity", "catalogStore as store", "siteSettings as settings", "lastAnswer as last", "supabaseClient as client"].map((x) => {
        const [file, , name = file] = x.split(" ");
        return `export * as ${name} from "./${file}";`;
      }).join("\n"));
    Object.assign(tab, lib, {
      session, document: doc,
      who: () => lib.identity.getIdentity(),
      cat: (scope = "member") => lib.store.getCatalog(scope),
      /** Back to this tab after a look at another app. */
      async leaveAndReturn(ms) {
        doc.visibilityState = "hidden"; tab.fire("visibilitychange");
        await advance(ms);
        doc.visibilityState = "visible"; tab.fire("visibilitychange");
      },
      close() {
        tab.closed = true; doc.visibilityState = "hidden"; phone.tabs.splice(phone.tabs.indexOf(tab), 1);
        void lib.client.supabase.auth.stopAutoRefresh();
      },
      signIn: (who) => { phone.active = tab; return lib.client.supabase.auth.signInWithPassword({ email: server.people[who].email, password: "x" }); },
      signOut: () => { phone.active = tab; lib.identity.signOut(); },
    });
    return tab;
  };
  /** Somebody signed in on this phone in an earlier visit. */
  phone.signedIn = (who, life) => { phone.localStorage[KEY] = JSON.stringify(server.newSession(who, life)); };
  phone.stored = () => JSON.parse(phone.localStorage[KEY] ?? "null");
  /** Everything a curious person could find on the phone. */
  phone.everything = () => JSON.stringify([{ ...phone.localStorage }, [...phone.kv], phone.tabs.map((t) => ({ ...t.session }))]);
  return phone;
}
export const KEY = "sb-vpfyrbkczmdkbzezwwpb-auth-token";
