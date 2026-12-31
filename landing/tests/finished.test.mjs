// lib/finished.ts: products that ran out. What the server's answers mean, what a screen says about every outcome,
// and that a row does not move under his finger when the lists are read again.
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { loadTs } from "./parity/load-ts.mjs";

let n = 0;
const t = (name, fn) => { fn(); n++; console.log("✓", name); };
const { alreadySay, aloud, askHe, doneBut, doneSay, isFinished, isThere, lostSay, mergeLists, otherSay, parseLists, refusedSay, SIMULATED, statusSay, toItem, toRequest, wayOf, whenHe } = await loadTs("finished");
const { parseRpcError } = await loadTs("inventory");
const repo = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

// ---------------------------------------------------------- the answers ---

const product = (id, more = {}) => ({ id, name: `מוצר ${id}`, sku: "69", barcode: "", category: "כדורים", stock_quantity: -1, picture_link: "https://x/1", rotation_override: null, price: "12.50", ...more });

t("finished_products(): every list, with the types of the screen", () => {
  const l = parseLists({
    likely: [product("a", { stock_quantity: "-3", rotation_override: 90 })],
    moved: [{ ...product("b", { category: "ניגמרים" }), moved_at: "2026-12-25T10:00:00Z", from_group: 11, from_category: "כדורים", by: null }],
    open: [{ id: "req-1", status: "unknown", last_error: "timeout", back: true, product: product("c") }],
  });
  assert.deepEqual(l.likely, [{ id: "a", name: "מוצר a", sku: "69", barcode: "", category: "כדורים", stock_quantity: -3, picture_link: "https://x/1", rotation_override: 90 }]);
  assert.equal(l.moved[0].from_category, "כדורים");
  assert.equal(l.moved[0].hidden, false, "a server that does not say it yet");
  assert.equal(l.moved[0].by, null);
  assert.deepEqual([l.open[0].id, l.open[0].request, l.open[0].status, l.open[0].last_error, l.open[0].back], ["c", "req-1", "unknown", "timeout", true]);
});
t("an answer that is none is never \"nothing ran out\"", () => {
  for (const raw of [null, undefined, "", "[]", [], {}, { likely: [], moved: [] }, { likely: {}, moved: [], open: [] }, 7]) assert.equal(parseLists(raw), null, JSON.stringify(raw));
  assert.deepEqual(parseLists({ likely: [], moved: [], open: [] }), { likely: [], moved: [], open: [] });
});
t("a damaged row is left out, the others stay; one without a name or a stock is a product all the same", () => {
  const l = parseLists({
    likely: [null, 3, {}, { id: 5, name: "x" }, product("a", { name: "  ", category: null, sku: null, stock_quantity: null, picture_link: "" })],
    moved: ["x", { ...product("b"), moved_at: 5, by: "  " }],
    open: [{ id: "r1", status: "strange", product: product("c") }, { id: "r2", status: "pending" }, { status: "pending", product: product("d") }, { id: "r3", status: "pending", product: product("e") }],
  });
  assert.deepEqual(l.likely, [{ id: "a", name: "מוצר בלי שם", sku: "", barcode: "", category: "", stock_quantity: null, picture_link: null, rotation_override: null }]);
  assert.deepEqual([l.moved.length, l.moved[0].moved_at, l.moved[0].by, l.moved[0].from_category], [1, null, null, ""]);
  assert.deepEqual(l.open.map((o) => [o.id, o.request, o.back]), [["e", "r3", false]]);
  assert.equal(toItem(undefined), null);
});
t("the group is the finished one by its number, or by its name in both spellings", () => {
  for (const p of [{ group_id: 999 }, { group_id: 3, category: "ניגמרים" }, { category: "מוצרים נגמרים" }]) assert.ok(isFinished(p), JSON.stringify(p));
  for (const p of [{ group_id: 9999, category: "לא פעילים" }, { group_id: 1, category: "כדורים" }, { category: null }, {}]) assert.ok(!isFinished(p), JSON.stringify(p));
});
t("a request: a move, the way back, or another change of the product", () => {
  const row = (more) => toRequest({ id: "r", status: "pending", last_error: null, old_group_id: null, new_group_id: null, old_category: null, new_category: null, ...more });
  assert.equal(wayOf(row({ old_group_id: 11, new_group_id: 999, old_category: "כדורים", new_category: "ניגמרים" })), "move");
  assert.equal(wayOf(row({ old_group_id: 999, new_group_id: 11, old_category: "ניגמרים", new_category: "כדורים" })), "back");
  assert.equal(wayOf(row({})), null, "a name, a price");
  assert.equal(wayOf(row({ old_group_id: 11, new_group_id: 11 })), null);
  for (const bad of [null, {}, { id: "r" }, { id: "r", status: "x" }, [{ id: "r", status: "done" }]]) assert.equal(toRequest(bad), null, JSON.stringify(bad));
});

// ------------------------------------------------ the lists, read again ---

const lists = (likely, moved = [], open = []) => ({ likely: likely.map((id) => ({ id })), moved: moved.map((id) => ({ id })), open: open.map((id) => ({ id })) });
const ids = (l) => [l.open, l.likely, l.moved].map((rows) => rows.map((r) => r.id).join(""));
t("he has just come: as the server says, and what is not over stands on top and nowhere else", () => {
  assert.deepEqual(ids(mergeLists(null, lists(["a", "b"], ["c", "d"], ["b", "d"]), () => true)), ["bd", "a", "c"]);
});
t("a row he acted on stays where it is, and nothing above it moves", () => {
  const old = lists(["a", "b", "c", "d"], ["x", "y"]);
  // b was moved: the server has it in the other list now, on top.
  assert.deepEqual(ids(mergeLists(old, lists(["a", "c", "d"], ["b", "x", "y"]), (id) => id === "b")), ["", "abcd", "bxy"]);
  // y was brought back, and a (which he did not touch) was moved by somebody else in Rivhit.
  assert.deepEqual(ids(mergeLists(old, lists(["b", "c", "d"], ["a", "x"]), (id) => id === "y")), ["", "bcd", "axy"]);
  // All of them, one after the other.
  assert.deepEqual(ids(mergeLists(old, lists([], ["d", "c", "b", "a", "x", "y"]), (id) => "abcd".includes(id))), ["", "abcd", "dcbaxy"]);
  // The list became much shorter than the place of the row.
  assert.deepEqual(ids(mergeLists(old, lists([], []), (id) => id === "d")), ["", "d", ""]);
});
t("one that stopped does not jump to the top while he looks at it; one from the search comes there", () => {
  const old = lists(["a", "b"], ["x"]);
  assert.deepEqual(ids(mergeLists(old, lists(["a", "b"], ["x"], ["b"]), (id) => id === "b")), ["", "ab", "x"]);
  assert.deepEqual(ids(mergeLists(old, lists(["a", "b"], ["x"], ["z"]), (id) => id === "z")), ["z", "ab", "x"]);
  // On top already, and done now: it stays there with its answer.
  assert.deepEqual(ids(mergeLists(lists(["a"], [], ["q", "r"]), lists(["a"], ["q"], ["r"]), (id) => "qr".includes(id))), ["qr", "a", ""]);
});

// ------------------------------------------------------------ the words ---

const rpc = (message, code = "P0001", status = 400) => parseRpcError({ message, code, status });
const all = [
  ...["move", "back", "drop", "drop-unknown"].flatMap((q) => [askHe(q), askHe(q, "כדורים"), askHe(q, "כדורים", true)]).map((a) => `${a.before}X${a.after}`),
  ...[false, true].flatMap((back) => [
    ...["pending", "in_progress", "unknown", "failed", "cancelled"].flatMap((s) => [statusSay(s, null, back), statusSay(s, null, back, true)]),
    statusSay("unknown", "שדות אחרים בפריט שונו ברווחית מאז הצילום (sale_nis) — לא נשלח עדכון", back),
    ...["הפריט שונה ברווחית מאז הבקשה (category) — לא עודכן", "הפריט לא נמצא בקטגוריה המבוקשת. לא נשלח שוב", "הפריט לא נמצא ברווחית"].map((e) => statusSay("failed", e, back)),
    doneSay(back, "כדורים"), doneSay(back, null), doneSay(back, "כדורים", { late: true }), doneSay(back, "כדורים", { hidden: true }), doneSay(back, "כדורים", { bare: true }), alreadySay(back), lostSay(back),
    ...["להנהלה בלבד", "INV_NOT_FOUND", "INV_PRODUCT_UNAVAILABLE", "INV_NO_FORMER_GROUP", "boom", ""].map((m) => refusedSay(rpc(m), back)),
    refusedSay({ kind: "network" }, back), refusedSay({ kind: "missing_backend" }, back),
  ]),
  otherSay("move"), otherSay("back"), otherSay(null), SIMULATED,
].map((x) => (typeof x === "string" ? x : x.text));

t("the question names the product, Rivhit and the site", () => {
  const q = askHe("move");
  assert.equal(`${q.before}כדור גומי${q.after}`, "להעביר את ״כדור גומי״ ל״ניגמרים״ ברווחית ולהוריד מהאתר?");
  assert.deepEqual([q.yes, q.no], ["כן, להעביר", "ביטול"]);
  const b = askHe("back", "כדורים");
  assert.equal(`${b.before}כדור גומי${b.after}`, "להחזיר את ״כדור גומי״ ל״כדורים״ ברווחית ולהציג שוב באתר?");
  assert.ok(askHe("back").after.includes("לקטגוריה הקודמת שלו"), "where it came from is not known on every screen");
  const h = askHe("back", "מבצעים", true);
  assert.equal(`${h.before}כדור${h.after}`, "להחזיר את ״כדור״ ל״מבצעים״ ברווחית? באתר הוא יישאר מוסתר.");
});
t("done: what is true, in Rivhit and on the site", () => {
  assert.deepEqual(doneSay(false, "כדורים"), { tone: "ok", text: "✓ עבר ל״ניגמרים״ וירד מהאתר." });
  assert.deepEqual(doneSay(true, "כדורים"), { tone: "ok", text: "✓ חזר ל״כדורים״ וחזר לאתר." });
  assert.ok(!/וירד מהאתר/.test(doneSay(false, null, { late: true }).text));
  assert.ok(!/וחזר לאתר/.test(doneSay(true, "כדורים", { late: true }).text));
  const hidden = doneSay(true, "כדורים", { hidden: true });
  assert.ok(/עדיין מוסתר/.test(hidden.text) && hidden.help === "hide");
  assert.ok(!SIMULATED.text.includes("✓"), "in a simulation nothing was moved");
});
t("back in Rivhit and not on the site: why, and what has to happen", () => {
  const say = (word) => doneSay(true, "כדורים", doneBut(word)).text;
  assert.equal(say(null), "✓ חזר ל״כדורים״ וחזר לאתר.");
  assert.equal(say("אין לפריט שם או מחיר ברווחית, ולכן הוא לא מופיע באתר"), "✓ חזר ל״כדורים״ ברווחית. לאתר הוא יחזור כשיהיו לו שם ומחיר ברווחית.");
  for (const word of ["המחיר השתנה ברווחית. באתר הפריט יופיע בסנכרון הבא", "עודכן ברווחית; העדכון באתר ייכנס בסנכרון הבא"]) assert.equal(say(word), "✓ חזר ל״כדורים״ ברווחית. לאתר הוא חוזר תוך 15 דקות.");
});
t("every status has the button that helps, and only a request that is over is asked for again", () => {
  const helps = Object.fromEntries(["pending", "in_progress", "unknown", "failed", "cancelled"].map((s) => [s, statusSay(s, null, false).help]));
  assert.deepEqual(helps, { pending: "go", in_progress: "go", unknown: "go", failed: "again", cancelled: "again" });
  assert.equal(statusSay("pending", null, false).label, "נסו שוב");
  assert.equal(statusSay("pending", null, false, true).label, "להמשיך", "found after a reload: nobody has tried it");
  assert.equal(statusSay("unknown", null, false).label, "בדיקה חוזרת");
  assert.equal(statusSay("unknown", "ערך לא צפוי ברווחית (category) — לא נשלח עדכון", false).help, "anew");
  const waits = [false, true].map((back) => statusSay("pending", "HTTP 504", back, false, true));
  assert.deepEqual(waits.map((s) => [s.tone, s.help, s.label, s.text.split(".")[0]]), [["ok", "go", "לבדוק עכשיו", "✓ ירד מהאתר"], ["ok", "go", "לבדוק עכשיו", "✓ חזר לאתר"]], "Rivhit is down: it is done here, and goes on by itself");
  assert.equal(statusSay("failed", null, false, false, true).help, "again", "one that is over does not wait");
  assert.equal(lostSay(false).help, "go", "never a second request while the first may be on its way");
});
t("refused by Rivhit: its reason in Hebrew, and nothing of a program", () => {
  assert.equal(statusSay("failed", "הפריט חסום לעדכון", false).text, "רווחית לא קיבלה את ההעברה: הפריט חסום לעדכון. שום דבר לא השתנה.");
  assert.equal(statusSay("failed", "Item.Update error_code -24", true).text, "רווחית לא קיבלה את ההחזרה. שום דבר לא השתנה.");
  assert.equal(statusSay("failed", null, false).text, "רווחית לא קיבלה את ההעברה. שום דבר לא השתנה.");
  for (const e of ["הפריט שונה ברווחית מאז הבקשה (category) — לא עודכן", "הפריט שונה ברווחית מאז הבקשה (item_name, category) — לא עודכן"]) assert.ok(statusSay("failed", e, false).text.startsWith("בינתיים המוצר עבר ברווחית לקטגוריה אחרת"), e);
});
t("the answer was lost and Rivhit does not have it: it was not sent again, and he decides", () => {
  const say = statusSay("failed", "הפריט לא נמצא בקטגוריה המבוקשת. לא נשלח שוב", false);
  assert.deepEqual([say.tone, say.help, say.label], ["warn", "again", "נסו שוב"]);
  assert.ok(say.text.includes("לא נשלחה שוב") && !say.text.includes("שום דבר לא השתנה"), "somebody may have been there");
});
t("the words of the engine that this file looks for are still its words", () => {
  const engine = repo("supabase/functions/inventory-sync/engine.ts");
  for (const [word, times] of [["לא נשלח עדכון", 2], ["לא נשלח שוב", 1], ["הפריט שונה ברווחית מאז הבקשה", 1], ["'אין לפריט שם או מחיר ברווחית", 1], ["'המחיר השתנה ברווחית. באתר הפריט יופיע בסנכרון הבא'", 1], ["עודכן ברווחית; העדכון באתר ייכנס בסנכרון הבא", 1]]) assert.ok(engine.split(word).length - 1 >= times, word);
  assert.ok(/conflicts\.push\('category'\)/.test(engine), "the field of a conflict is called category");
});
t("refused by the database", () => {
  assert.equal(refusedSay(rpc("להנהלה בלבד"), false).help, undefined);
  assert.equal(refusedSay({ kind: "network" }, false).text, "אין חיבור. שום דבר לא השתנה.");
  assert.equal(refusedSay(rpc("INV_PRODUCT_UNAVAILABLE"), false).help, "hide");
  assert.ok(refusedSay(rpc("INV_NO_FORMER_GROUP"), true).text.startsWith("לא ידוע מאיזו קטגוריה"));
  assert.equal(refusedSay(rpc("INV_NO_FORMER_GROUP"), true).help, undefined, "asking again says the same");
  assert.equal(refusedSay(rpc("something in English"), false).text, "ההעברה לא יצאה לדרך. שום דבר לא השתנה.");
  assert.ok(isThere(rpc("INV_ALREADY_FINISHED")) && isThere(rpc("INV_NOT_FINISHED")) && !isThere(rpc("INV_NOT_FOUND")) && !isThere({ kind: "network" }));
  // The database really says it like that.
  const sql = repo("supabase/2026-12-finished-products.sql");
  for (const code of ["INV_NOT_FOUND", "INV_PRODUCT_UNAVAILABLE", "INV_ALREADY_FINISHED", "INV_NOT_FINISHED", "INV_NO_FORMER_GROUP", "INV_EDIT_PENDING:%", "להנהלה בלבד"]) assert.ok(sql.includes(`raise exception '${code}'`), code);
});
t("Hebrew, short, without a word of the trade", () => {
  for (const text of all) {
    assert.ok(/[א-ת]/.test(text), text);
    assert.ok(!/[A-WYZa-z_]|undefined|null/.test(text), `a word in English: ${text}`);
    assert.ok(!/[—–"]/.test(text), `a dash, or straight quotation marks: ${text}`);
    assert.ok(!/סנכרון|קבוצה|שרת החזיר/.test(text), `a word of the trade: ${text}`);
    assert.ok(text.length < 175, `${text.length} letters: ${text}`);
    assert.ok(/[.?…]$/.test(text), `no end: ${text}`);
  }
});
t("with the name of the product, for whoever does not see its line any more", () => {
  assert.equal(aloud("כדור גומי", doneSay(false, null)), "✓ ״כדור גומי״ עבר ל״ניגמרים״ וירד מהאתר.");
  assert.equal(aloud("כדור גומי", refusedSay({ kind: "network" }, false)), "״כדור גומי״: אין חיבור. שום דבר לא השתנה.");
  // What is not over stands on top of the screen, and he is somewhere else.
  assert.equal(aloud("כדור גומי", statusSay("pending", null, false)), "״כדור גומי״: רווחית לא ענתה, ושום דבר עוד לא השתנה. ממשיכים במסך ״מוצרים שנגמרו״.");
});
t("when it was moved: today, yesterday, a date, in Israel time", () => {
  const now = new Date("2026-12-25T10:00:00Z"); // 12:00 in Israel
  assert.equal(whenHe("2026-12-25T07:05:00Z", now), "היום, 09:05");
  assert.equal(whenHe("2026-12-24T22:30:00Z", now), "היום, 00:30", "after midnight in Israel, and not in Greenwich");
  assert.equal(whenHe("2026-12-24T21:30:00Z", now), "אתמול, 23:30");
  assert.equal(whenHe("2026-12-01T08:00:00Z", now), "1.12, 10:00");
  assert.equal(whenHe("2027-01-01T08:00:00Z", new Date("2027-01-02T08:00:00Z")), "אתמול, 10:00");
  for (const bad of [null, "", "x"]) assert.equal(whenHe(bad, now), "");
});

console.log(`\n${n} finished tests passed`);
