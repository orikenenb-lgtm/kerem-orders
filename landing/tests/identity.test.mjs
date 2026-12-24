// Who is signed in (lib/identity.ts, lib/auth.tsx), on phones that are shared,
// offline, blocked or full of old data. The real modules and the real
// supabase-js, on a pretend phone and server (tests/parity/phone.mjs).
import { strict as assert } from "node:assert";
import { advance, DAY, HOUR, KEY, later, MIN, newPhone, newServer } from "./parity/phone.mjs";

let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log("✓", name); };
const names = (calls) => calls.map((c) => c.what);
/** Nothing that tells who `p` is, or what he pays, is left on the phone. */
const noTrace = (phone, p, more = []) => {
  const all = phone.everything();
  for (const x of [p.id, p.email, p.full_name, p.business_name, p.phone, ...more]) assert.ok(!all.includes(x), `still on the phone: ${x} in ${all.slice(0, 2000)}`);
};
const CATALOG = "/catalog/";

await t("a guest: known at once, and nobody is asked about him", async () => {
  const server = newServer(), phone = newPhone(server);
  const page = await phone.open(CATALOG);
  assert.equal(page.who().phase, "guest");
  await advance(2000);
  assert.equal(page.who().phase, "guest");
  assert.equal(server.count("app_bootstrap"), 0);
});

await t("signing in: nothing is claimed before the server answered", async () => {
  const server = newServer(), phone = newPhone(server);
  const page = await phone.open("/login/");
  const seen = [];
  page.identity.subscribe(() => seen.push([page.who().phase, page.who().profile?.role ?? null]));
  const done = page.signIn("avi");
  await advance(500);
  assert.equal((await done).error, null);
  assert.deepEqual(seen.slice(0, 2), [["new", null], ["confirmed", "manager"]]);
  assert.equal(page.who().session.user.id, server.people.avi.id);
});

await t("the next visit: his page at once, and one call confirms it", async () => {
  const server = newServer(), phone = newPhone(server);
  phone.signedIn("dana");
  (await phone.open(CATALOG)); await advance(5000); phone.tabs[0].close();
  later(20 * MIN);
  server.calls.length = 0;
  const page = await phone.open(CATALOG);
  assert.equal(page.who().phase, "cached", "before anything was asked");
  assert.equal(page.who().profile.discount_percent, 10);
  assert.equal(server.calls.length, 0);
  await advance(1000);
  assert.equal(page.who().phase, "confirmed");
  assert.deepEqual(names(server.calls), ["app_bootstrap"]);
  assert.ok(server.calls[0].args.p_have, "and the products are not sent again");
});

await t("the next day, the token has expired: the page does not wait for the new one", async () => {
  const server = newServer(), phone = newPhone(server);
  phone.signedIn("dana");
  (await phone.open(CATALOG)); await advance(5000); phone.tabs[0].close();
  later(DAY);
  server.calls.length = 0;
  const page = await phone.open(CATALOG);
  const { session } = page.who();
  assert.equal(page.who().phase, "cached");
  await advance(2000);
  assert.deepEqual(names(server.calls), ["auth:refresh_token", "app_bootstrap"]);
  assert.equal(page.who().phase, "confirmed");
  assert.equal(page.who().session, session, "a new token is not a new session for the pages");
  assert.notEqual(phone.stored().access_token, session.access_token);
});

await t("no network at the start, an expired token: he stays signed in, and it heals itself", async () => {
  const server = newServer(), phone = newPhone(server);
  phone.signedIn("avi");
  (await phone.open(CATALOG)); await advance(5000); phone.tabs[0].close();
  later(DAY);
  server.offline = true;
  const page = await phone.open(CATALOG);
  const phases = new Set();
  page.identity.subscribe(() => phases.add(page.who().phase));
  await advance(3 * MIN, 100);
  assert.equal(page.who().phase, "cached");
  assert.equal(page.who().profile.role, "manager");
  assert.equal(page.who().error, true);
  assert.ok(phone.stored(), "the session is still there");
  assert.ok(!phases.has("guest") && !phases.has("new"), [...phases].join());
  server.offline = false;
  page.fire("online");
  await advance(2 * MIN, 100);
  assert.equal(page.who().phase, "confirmed");
  assert.equal(page.who().error, false);
});

await t("no network and nothing known: he waits, and never becomes a customer or a guest", async () => {
  const server = newServer({ offline: true }), phone = newPhone(server);
  phone.signedIn("avi");
  const page = await phone.open("/admin/");
  await advance(2 * MIN, 100);
  assert.equal(page.who().phase, "new");
  assert.equal(page.who().profile, null);
  server.offline = false;
  await page.leaveAndReturn(1000);
  await advance(3000);
  assert.equal(page.who().phase, "confirmed");
  assert.equal(page.who().profile.role, "manager");
});

await t("a changed role and discount correct the screen by themselves", async () => {
  const server = newServer(), phone = newPhone(server);
  phone.signedIn("avi");
  const first = await phone.open("/admin/"); await advance(5000);
  first.last.saveLast("orders", ["הזמנה סודית"]); await advance(100);
  first.close();
  server.people.avi.role = "customer";
  server.people.avi.discount_percent = 7;
  const page = await phone.open("/admin/");
  assert.equal(page.who().profile.role, "manager", "as of the last visit");
  await advance(1000);
  assert.equal(page.who().profile.role, "customer");
  assert.equal(page.cat().discount, 7);
  assert.equal(await Promise.race([page.last.readLast("orders"), advance(50)]) ?? null, null, "lists he may no longer see are gone");
  assert.ok(!phone.everything().includes("הזמנה סודית"));
});

await t("a right that was taken away takes its lists with it, a new right does not", async () => {
  const server = newServer(), phone = newPhone(server);
  const { id } = server.people.noa;
  const lists = () => [...phone.kv.keys()].filter((k) => k.startsWith("last:")).length;
  const visit = async (staff, quotes) => {
    server.staff[id] = staff; server.quotes[id] = quotes;
    const page = await phone.open("/admin/quotes/"); await advance(5000);
    const left = lists();
    page.last.saveLast("quotes", [1]); await advance(100);
    page.close();
    return left;
  };
  phone.signedIn("noa");
  await visit({ level: "viewer", view: true, count: false }, { level: "worker", view: true, pick: true });
  assert.equal(await visit({ level: "count_only", view: true, count: true }, { level: "worker", view: true, pick: true }), 1, "more: kept");
  assert.equal(await visit({ level: "count_only", view: true, count: true }, { level: null, view: false, pick: false }), 0, "no more quotes: gone");
  assert.equal(await visit({ level: null, view: false, count: false }, { level: null, view: false }), 0, "no more stock count: gone");
  assert.equal(await visit({ level: null, view: false, count: false }, { level: null, view: false }), 1, "the same: kept");
});

await t("a question about his rights that failed changes nothing: he keeps what he had", async () => {
  const server = newServer({ installed: false }), phone = newPhone(server);
  const { id } = server.people.noa;
  server.staff[id] = { level: "count_only", view: true, count: true }; server.quotes[id] = { level: "worker", view: true };
  phone.signedIn("noa");
  (await phone.open(CATALOG)); await advance(5000); phone.tabs[0].close();
  for (const name of ["my_staff_access", "my_quote_access"]) server.instead[name] = { status: 500, body: { message: "x" } };
  const page = await phone.open(CATALOG); await advance(5000);
  assert.equal(page.who().phase, "confirmed");
  assert.deepEqual([page.who().staff.count, page.who().quotes.view], [true, true]);
});

await t("... but an old no to the price quotes is then not a no: the owner may have just let him in", async () => {
  const server = newServer({ installed: false }), phone = newPhone(server);
  server.quotes[server.people.noa.id] = { level: null, view: false };
  phone.signedIn("noa");
  (await phone.open(CATALOG)); await advance(5000); phone.tabs[0].close();
  server.instead.my_quote_access = { status: 500, body: { message: "x" } };
  const page = await phone.open(CATALOG); await advance(5000);
  assert.deepEqual([page.who().phase, page.who().quotes], ["confirmed", undefined]);
  delete server.instead.my_quote_access;
  void page.store.refreshCatalog("member", true); await advance(5000);
  assert.equal(page.who().quotes.view, false, "a real no is a no");
});

await t("after a sign-out nothing of him is left for the next person", async () => {
  const server = newServer(), phone = newPhone(server);
  const { dana, noa } = server.people;
  server.overrides = [{ product_id: "a", user_id: dana.id, price: 3.33 }, { product_id: "b", user_id: noa.id, price: 4.44 }];
  const mine = { kt_cart_v2: '{"a":{"qty":1}}', "kt_quote_marks_v1:x:1": "marks", "kt_quote_draft_v1:x:1": "draft", kt_inv_pending_v1: "pending", kt_grid_cols: "3", kt_a11y: "a", kt_reg_draft: "r", kt_last_email: "e", someone_elses_site: "z" };
  Object.assign(phone.localStorage, mine);
  phone.signedIn("dana");
  const page = await phone.open(CATALOG); await advance(4000);
  phone.localStorage[`kt_quotes_menu:${dana.id}`] = "1";
  phone.localStorage[`kt_quotes_access:${dana.id}`] = "{}";
  page.session[`kt_quotes_asked:${dana.id}`] = "1";
  page.session["kt-catalog-return-v1"] = JSON.stringify({ uid: dana.id });
  page.last.saveLast("orders", [{ name: "ההזמנה של דנה" }]); await advance(100);
  assert.ok(phone.everything().includes("3.33"));

  page.signOut();
  assert.equal(page.who().phase, "guest", "at once");
  assert.deepEqual([page.cat().rows.length, page.cat().priceMap.size, page.cat().discount], [0, 0, 0]);
  assert.equal(phone.stored(), null);
  await advance(1000);
  noTrace(phone, dana, ["3.33", "ההזמנה של דנה"]);
  for (const [k, v] of Object.entries(mine)) assert.equal(phone.localStorage[k], v, `${k} must survive`);

  const seen = [];
  page.identity.subscribe(() => seen.push([page.who().profile?.id, page.cat().priceMap.get("a")?.mine, page.cat().discount]));
  const done = page.signIn("noa"); await advance(3000); await done;
  assert.equal(page.who().profile.id, noa.id);
  assert.deepEqual(page.cat().priceMap.get("b"), { mine: 4.44 });
  assert.ok(seen.every(([id, price, discount]) => id !== dana.id && price === undefined && discount === 0), JSON.stringify(seen));
  noTrace(phone, dana, ["3.33"]);
});

await t("signing out in the moment the answer arrives: it is not written behind his back", async () => {
  const server = newServer({ slow: 200 }), phone = newPhone(server);
  phone.signedIn("dana");
  const page = await phone.open(CATALOG);
  while (page.who().phase !== "confirmed") await advance(10, 10);
  assert.equal(phone.kv.size, 0, "it waits for a quiet moment to write");
  page.signOut();
  await advance(10_000);
  noTrace(phone, server.people.dana);
  assert.equal(phone.kv.size, 0);
});

await t("another user's session on this phone: the first one's memory goes, unseen", async () => {
  const server = newServer(), phone = newPhone(server);
  const { dana } = server.people;
  server.overrides = [{ product_id: "a", user_id: dana.id, price: 3.33 }];
  phone.signedIn("dana");
  const first = await phone.open(CATALOG); await advance(4000);
  first.last.saveLast("orders", ["ההזמנה של דנה"]); await advance(100);
  first.close();
  phone.signedIn("noa"); // no sign-out in between
  const page = await phone.open(CATALOG);
  assert.equal(page.who().phase, "new");
  assert.equal(page.cat().rows.length, 0);
  await advance(3000);
  assert.equal(page.who().profile.id, server.people.noa.id);
  assert.equal(page.cat().priceMap.size, 0);
  noTrace(phone, dana, ["3.33", "ההזמנה של דנה"]);
});

await t("a session that ended while the phone was closed leaves nothing behind", async () => {
  const server = newServer(), phone = newPhone(server);
  phone.signedIn("dana");
  (await phone.open(CATALOG)); await advance(4000); phone.tabs[0].close();
  delete phone.localStorage[KEY];
  const page = await phone.open(CATALOG);
  assert.equal(page.who().phase, "guest");
  await advance(5000);
  noTrace(phone, server.people.dana);
});

await t("signing out without a network and with an old token really signs out", async () => {
  const server = newServer(), phone = newPhone(server);
  phone.signedIn("dana");
  (await phone.open(CATALOG)); await advance(5000); phone.tabs[0].close();
  later(DAY);
  server.offline = true;
  const page = await phone.open(CATALOG);
  await advance(500);
  page.signOut();
  assert.equal(phone.stored(), null, "the session is gone from the phone at once");
  assert.equal(page.who().phase, "guest");
  await advance(MIN, 100);
  server.offline = false;
  await advance(3 * MIN, 100);
  assert.equal(phone.stored(), null, "and nothing brings it back");
  assert.equal(page.who().phase, "guest");
  noTrace(phone, server.people.dana);
  const again = await phone.open(CATALOG);
  assert.equal(again.who().phase, "guest");
});

await t("the server is told about a sign-out, also with an old token, and nobody waits for it", async () => {
  const server = newServer(), phone = newPhone(server);
  phone.signedIn("dana");
  const computer = server.newSession("dana"); // in his shop
  const page = await phone.open(CATALOG); await advance(3000);
  assert.equal(server.sessions.size, 2);
  page.signOut();
  await advance(1000);
  assert.deepEqual([...server.sessions.keys()], [computer.refresh_token], "this phone, and not his computer");

  phone.signedIn("dana", 1);
  later(HOUR);
  const old = await phone.open("/login/");
  old.signOut();
  await advance(2000);
  assert.deepEqual([...server.sessions.keys()], [computer.refresh_token], "a token that was renewed for it is the same session");
});

await t("whoever signs in while the old sign-out is still trying is not thrown out", async () => {
  const server = newServer(), phone = newPhone(server);
  phone.signedIn("dana", 1);
  later(HOUR);
  server.instead["auth:refresh_token"] = "hang";
  const page = await phone.open("/login/");
  await advance(300);
  page.signOut();
  const done = page.signIn("noa"); await advance(1000); assert.equal((await done).error, null);
  page.identity.checkSession(); // the sign-in page moves on to the catalogue
  await advance(1000);
  assert.equal(page.who().phase, "confirmed", "he does not wait for the other one's token");
  delete server.instead["auth:refresh_token"];
  await advance(2 * MIN, 100);
  assert.equal(page.who().profile.id, server.people.noa.id);
  assert.equal(phone.stored().user.id, server.people.noa.id);
});

await t("two tabs: a sign-out in one is a sign-out in both", async () => {
  const server = newServer(), phone = newPhone(server);
  phone.signedIn("dana");
  const one = await phone.open(CATALOG), two = await phone.open("/account/"); await advance(3000);
  assert.equal(two.who().phase, "confirmed");
  one.signOut();
  await advance(100);
  assert.equal(two.who().phase, "guest");
  assert.equal(two.cat().rows.length, 0);
  await advance(5000);
  noTrace(phone, server.people.dana);
});

await t("two tabs: an answer that comes after the sign-out in the other tab is thrown away", async () => {
  const server = newServer({ slow: 1000 }), phone = newPhone(server);
  phone.signedIn("dana");
  const one = await phone.open(CATALOG), two = await phone.open(CATALOG);
  await advance(900); // both calls are on their way
  one.signOut();
  await advance(10_000);
  for (const page of [one, two]) { assert.equal(page.who().phase, "guest"); assert.equal(page.cat().rows.length, 0); }
  noTrace(phone, server.people.dana);
});

await t("a list that was still on its way for the one who left is not kept for the one who came", async () => {
  const server = newServer(), phone = newPhone(server);
  phone.signedIn("dana");
  const page = await phone.open("/account/"); await advance(3000);
  page.signOut(); await advance(1000);
  const done = page.signIn("noa"); await advance(2000); await done;
  page.last.saveLast("orders", ["ההזמנה של דנה"]); // her page asked before she left
  await advance(1000);
  assert.ok(!phone.everything().includes("ההזמנה של דנה"));
  await advance(MIN);
  page.last.saveLast("orders", ["ההזמנה של נועה"]); await advance(100);
  assert.ok(phone.everything().includes("ההזמנה של נועה"), "later lists are his");
});

await t("orphans of somebody else go when a new person signs in, whatever happened to the rest", async () => {
  const server = newServer(), phone = newPhone(server);
  const { dana } = server.people;
  phone.signedIn("dana");
  const first = await phone.open(CATALOG); await advance(4000);
  first.last.saveLast("orders", ["ההזמנה של דנה"]); await advance(100); first.close();
  delete phone.localStorage.kt_identity_v1; // e.g. the storage was full just then
  phone.signedIn("noa");
  await phone.open(CATALOG); await advance(3000);
  noTrace(phone, dana, ["ההזמנה של דנה"]);
});

await t("two tabs: another user in one is the user in both", async () => {
  const server = newServer(), phone = newPhone(server);
  phone.signedIn("dana");
  const one = await phone.open(CATALOG), two = await phone.open(CATALOG); await advance(3000);
  one.signOut(); await advance(100);
  const done = one.signIn("avi"); await advance(3000); await done;
  assert.equal(two.who().profile.id, server.people.avi.id);
  assert.equal(two.cat().discount, 0);
  noTrace(phone, server.people.dana);
});

await t("a token that arrives after the sign-out does not sign him in again", async () => {
  const server = newServer(), phone = newPhone(server);
  phone.signedIn("dana");
  const page = await phone.open(CATALOG); await advance(3000);
  page.signOut(); await advance(500);
  // As if another tab had saved a renewed token in the same moment.
  phone.signedIn("dana");
  page.fire("storage", { key: KEY, newValue: phone.localStorage[KEY] });
  assert.equal(page.who().phase, "guest");
  assert.equal(phone.stored(), null);
  // But his own sign-in counts, also right away.
  const done = page.signIn("dana"); await advance(2000); await done;
  assert.equal(page.who().phase, "confirmed");
});

await t("he signs in again in another tab: this one follows", async () => {
  const server = newServer(), phone = newPhone(server);
  phone.signedIn("dana");
  const one = await phone.open(CATALOG), two = await phone.open("/login/"); await advance(3000);
  one.signOut(); await advance(10_000);
  const done = two.signIn("dana"); await advance(3000); await done;
  assert.equal(one.who().phase, "confirmed");
  assert.equal(two.who().phase, "confirmed");
});

await t("blocked storage: he can sign in, work and sign out; nothing is kept", async () => {
  const server = newServer(), phone = newPhone(server);
  phone.storageBlocked = true; phone.idb = "throws";
  const computer = server.newSession("dana");
  const page = await phone.open("/login/");
  await advance(500);
  assert.equal(page.who().phase, "guest");
  const done = page.signIn("dana"); await advance(3000); assert.equal((await done).error, null);
  assert.equal(page.who().phase, "confirmed");
  assert.equal(page.cat().rows.length, 3);
  page.last.saveLast("orders", [1]);
  assert.deepEqual((await page.last.readLast("orders")).data, [1], "as long as the page is open");
  page.signOut(); await advance(2000);
  assert.equal(page.who().phase, "guest");
  assert.deepEqual([...server.sessions.keys()], [computer.refresh_token], "this phone, and not his computer");
  assert.equal(page.cat().rows.length, 0);
  assert.equal(phone.kv.size, 0);
  const again = page.signIn("dana"); await advance(3000); await again;
  assert.equal(await page.last.readLast("orders"), null, "the page itself has forgotten too");
  page.signOut(); await advance(2000);
  phone.storageBlocked = false;
  noTrace(phone, server.people.dana);
});

await t("... and a token that was being renewed when he left does not bring him back, however late", async () => {
  const server = newServer(), phone = newPhone(server);
  phone.storageBlocked = true; phone.idb = "throws";
  const page = await phone.open("/login/"); await advance(500);
  const done = page.signIn("dana"); await advance(2000); await done;
  const { session } = (await page.client.supabase.auth.getSession()).data;
  page.signOut(); await advance(5 * MIN);
  await page.client.supabase.auth._notifyAllSubscribers("TOKEN_REFRESHED", session); await advance(100);
  assert.equal(page.who().phase, "guest");
});

await t("the clock of the phone is set back after a sign-out: he can sign in at once", async () => {
  const server = newServer(), phone = newPhone(server);
  phone.signedIn("dana");
  const page = await phone.open(CATALOG); await advance(3000);
  page.signOut(); await advance(500);
  later(-HOUR);
  const done = page.signIn("dana"); await advance(2000); await done;
  assert.equal(page.who().phase, "confirmed");
});

await t("a sign-out reaches a tab that was opened before this version of the site", async () => {
  const server = newServer(), phone = newPhone(server);
  phone.signedIn("dana");
  const page = await phone.open(CATALOG); await advance(3000);
  // Such a tab listens to nothing but the library's own channel.
  const heard = [], old = new globalThis.BroadcastChannel(KEY);
  old.onmessage = (e) => heard.push(e.data.event);
  page.signOut(); await advance(500);
  assert.deepEqual(heard, ["SIGNED_OUT"]);
  assert.equal(page.who().phase, "guest");
  old.close();
});

await t("even where deleting failed, nobody is shown the list of somebody else", async () => {
  const server = newServer(), phone = newPhone(server);
  phone.signedIn("dana");
  const first = await phone.open(CATALOG); await advance(4000);
  first.last.saveLast("orders", ["ההזמנה של דנה"]); await advance(100); first.close();
  phone.kv.delete = () => false;
  phone.signedIn("noa");
  const page = await phone.open("/account/"); await advance(3000);
  let got = "waiting";
  void page.last.readLast("orders").then((x) => { got = x; }); await advance(100);
  assert.equal(got, null);
  assert.equal(page.who().profile.id, server.people.noa.id);
});

await t("storage that never answers: a last list is given up, not waited for", async () => {
  const server = newServer(), phone = newPhone(server);
  phone.signedIn("dana");
  const first = await phone.open(CATALOG); await advance(5000); first.close(); // it worked once, so it is asked
  phone.idb = "hangs";
  const page = await phone.open(CATALOG);
  let got = "waiting";
  void page.last.readLast("orders").then((x) => { got = x; });
  await advance(1400);
  assert.equal(got, "waiting", "a slow phone gets its time");
  await advance(200);
  assert.equal(got, null);
});

await t("a full storage: signing out still removes the session that is in it", async () => {
  const server = newServer(), phone = newPhone(server);
  phone.signedIn("dana");
  phone.storageFull = true; // the library now works from its own memory
  const page = await phone.open("/login/"); await advance(500);
  const done = page.signIn("dana"); await advance(2000); await done;
  assert.equal(page.who().phase, "confirmed");
  page.signOut(); await advance(2000);
  phone.storageFull = false;
  assert.equal(phone.stored(), null);
  assert.equal((await phone.open(CATALOG)).who().phase, "guest");
});

await t("a session that the server ended: signed out, and wiped", async () => {
  const server = newServer(), phone = newPhone(server);
  phone.signedIn("dana");
  (await phone.open(CATALOG)); await advance(5000); phone.tabs[0].close();
  later(DAY);
  server.sessions.clear(); // signed out on another device
  const page = await phone.open(CATALOG);
  assert.equal(page.who().phase, "cached");
  await advance(3000);
  assert.equal(page.who().phase, "guest");
  noTrace(phone, server.people.dana);
});

await t("the server refuses the token: it is renewed once, and he sees nothing of it", async () => {
  const server = newServer(), phone = newPhone(server);
  phone.signedIn("dana");
  server.instead.app_bootstrap = { status: 401, body: { code: "PGRST303", message: "JWT expired" } };
  const page = await phone.open(CATALOG);
  await advance(150);
  delete server.instead.app_bootstrap;
  await advance(1000);
  assert.deepEqual(names(server.calls), ["app_bootstrap", "auth:refresh_token", "app_bootstrap"]);
  assert.equal(page.who().phase, "confirmed");
});

await t("damaged, old or foreign memory is ignored", async () => {
  const good = (server) => ({ v: 1, uid: server.people.dana.id, at: Date.now(), profile: { ...server.people.dana }, staff: null, quotes: null });
  const cases = {
    "not JSON": () => "{", "a number": () => "7", "null": () => "null", "a list": () => "[]",
    "an older format": (c) => ({ ...c, v: 0 }), "a newer format": (c) => ({ ...c, v: 2 }), "without a user": (c) => ({ ...c, uid: undefined }),
    "without a profile": (c) => ({ ...c, profile: null }), "the profile of somebody else": (c) => ({ ...c, profile: { ...c.profile, id: "x" } }),
    "an unknown role": (c) => ({ ...c, profile: { ...c.profile, role: "king" } }), "31 days old": (c) => ({ ...c, at: Date.now() - 31 * DAY }),
    "from the future": (c) => ({ ...c, at: Date.now() + HOUR }), "without a time": (c) => ({ ...c, at: undefined }),
  };
  for (const [what, make] of Object.entries(cases)) {
    const server = newServer(), phone = newPhone(server);
    phone.signedIn("dana");
    const v = make(good(server));
    phone.localStorage.kt_identity_v1 = typeof v === "string" ? v : JSON.stringify(v);
    const page = await phone.open(CATALOG);
    assert.equal(page.who().phase, "new", what);
    await advance(1000);
    assert.equal(page.who().phase, "confirmed", what);
    page.close();
  }
  const server = newServer(), phone = newPhone(server);
  phone.signedIn("dana");
  phone.localStorage.kt_identity_v1 = JSON.stringify(good(server));
  assert.equal((await phone.open(CATALOG)).who().phase, "cached", "the good one is used");
});

await t("a damaged session is no session, and does not stop the page", async () => {
  const { error } = console;
  console.error = () => {}; // the library complains about them in its own way
  for (const text of ["{", "7", "{}", '{"access_token":"x"}', '"text"']) {
    const server = newServer(), phone = newPhone(server);
    phone.localStorage[KEY] = text;
    const page = await phone.open(CATALOG);
    await advance(500);
    assert.equal(page.who().phase, "guest", text);
    page.close();
  }
  console.error = error;
});

await t("no profile row: it is made once from the sign-up, never after an error", async () => {
  const server = newServer(), phone = newPhone(server);
  const { noa } = server.people;
  delete server.people.noa;
  phone.localStorage[KEY] = JSON.stringify((() => { server.people.noa = noa; const s = server.newSession("noa"); delete server.people.noa; return s; })());
  const page = await phone.open(CATALOG);
  await advance(3000);
  assert.equal(page.who().phase, "confirmed");
  assert.equal(page.who().profile.role, "customer");
  assert.equal(page.who().profile.full_name, "חדש");
  assert.equal(server.calls.filter((c) => c.what === "profiles").length, 1);
  assert.equal(server.count("app_bootstrap"), 2, "asked again, for what the database filled in");

  const other = newServer(), phone2 = newPhone(other);
  phone2.signedIn("avi");
  other.instead.app_bootstrap = { status: 500, body: { message: "x" } };
  const page2 = await phone2.open(CATALOG); await advance(10_000);
  assert.equal(page2.who().phase, "new");
  assert.equal(other.count("profiles"), 0);
});

await t("no profile row, and the question about his name fails: the name comes from the session", async () => {
  const server = newServer(), phone = newPhone(server);
  const { noa } = server.people;
  phone.signedIn("noa");
  delete server.people.noa;
  server.instead["auth:user"] = { status: 500, body: {} };
  const page = await phone.open(CATALOG); await advance(5000);
  assert.equal(page.who().profile.full_name, noa.full_name, "never an empty customer");
  assert.ok(!phone.localStorage.kt_identity_v1.includes("vat_number"), "and only what the screens use is kept");
});

await t("the flag is switched off: what the new way kept about people goes, his session stays", async () => {
  const server = newServer(), phone = newPhone(server);
  phone.signedIn("dana");
  const first = await phone.open(CATALOG); await advance(4000);
  first.last.saveLast("orders", [1]); await advance(100); first.close();
  const session = phone.stored(); server.calls.length = 0;
  const page = await phone.open(CATALOG, { flags: { ff_cached_identity: false } }); await advance(5000);
  assert.deepEqual([phone.kv.size, phone.localStorage.kt_identity_v1, phone.stored()], [0, undefined, session]);
  assert.equal(server.count("app_bootstrap"), 0);
  assert.equal(page.who().phase, "unknown", "lib/authLegacy.tsx does it alone");
  void page.settings.askSettings(); await advance(1000); // SiteHeader does it
  assert.equal(page.settings.getShopSettings().minOrder, 3500);
});

await t("coming back to the tab is not a sign-in: nothing is drawn again, nothing is asked twice", async () => {
  const server = newServer(), phone = newPhone(server);
  phone.signedIn("dana");
  const page = await phone.open(CATALOG); await advance(3000);
  const before = page.who();
  await page.leaveAndReturn(20_000); await advance(1000);
  assert.equal(page.who(), before);
  assert.equal(server.count("app_bootstrap"), 1);
  await page.leaveAndReturn(2 * MIN); await advance(1000);
  assert.equal(server.count("app_bootstrap"), 2, "after more than a minute the prices are checked");
  assert.equal(page.who(), before, "and the same answer changes nothing");
});

await t("an old event of another tab does not bring somebody back", async () => {
  const server = newServer(), phone = newPhone(server);
  phone.signedIn("dana");
  const asleep = await phone.open(CATALOG), other = await phone.open(CATALOG); await advance(3000);
  other.signOut(); await advance(5000);
  const done = other.signIn("avi"); await advance(3000); await done;
  const token = server.newSession("dana");
  // What a sleeping tab may still have in its mailbox.
  await asleep.client.supabase.auth._notifyAllSubscribers("TOKEN_REFRESHED", token, false);
  await advance(100);
  assert.equal(asleep.who().profile.id, server.people.avi.id);
  await asleep.client.supabase.auth._notifyAllSubscribers("SIGNED_OUT", null, false);
  assert.equal(asleep.who().profile.id, server.people.avi.id);
});

console.log(`\n${n} identity tests passed`);
process.exit(0);
