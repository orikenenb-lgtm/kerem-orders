// Unit tests for lib/staffAccess.ts (staff levels) — plain node, no deps.
// The TS source is transpiled on the fly so the tests run against the real code.
import { strict as assert } from "node:assert";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "../node_modules/typescript/lib/typescript.js";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "..", "lib", "staffAccess.ts"), "utf8");
const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const tmp = mkdtempSync(join(tmpdir(), "staff-"));
const mod = join(tmp, "staffAccess.mjs");
writeFileSync(mod, js);
const sa = await import(pathToFileURL(mod).href);

let n = 0;
const t = (name, fn) => { fn(); n++; console.log("✓", name); };

const caps = (lvl) => {
  const c = sa.capabilitiesFor(lvl);
  return c && ["view", "count", "approve", "report", "manage", "cost", "owner"].filter((k) => c[k]).join(",");
};

t("capabilitiesFor mirrors inv_can() / can_see_cost() / is_owner()", () => {
  assert.equal(caps("owner"), "view,count,approve,report,manage,cost,owner");
  assert.equal(caps("manager_full"), "view,count,approve,report,manage,cost");
  assert.equal(caps("manager"), "view,count,approve,report,manage");
  assert.equal(caps("count_approve"), "view,count,approve,report");
  assert.equal(caps("count_only"), "view,count");
  assert.equal(caps("viewer"), "view,report");
  assert.equal(sa.capabilitiesFor(null), null);
});

t("Hebrew labels for every level and 'none'", () => {
  assert.equal(sa.LEVEL_HE.owner, "בעלים");
  assert.equal(sa.LEVEL_HE.manager_full, "מנהל מלא");
  assert.equal(sa.LEVEL_HE.manager, "מנהל רגיל");
  assert.equal(sa.LEVEL_HE.count_approve, "ספירה + אישור");
  assert.equal(sa.LEVEL_HE.count_only, "ספירת מלאי בלבד");
  assert.equal(sa.LEVEL_HE.viewer, "צפייה בלבד");
  assert.equal(sa.levelLabel(null), "ללא הרשאה");
  assert.equal(sa.levelLabel("bogus"), "ללא הרשאה");
  for (const l of [...sa.STAFF_LEVELS, "none"]) assert.ok(sa.LEVEL_DESC[l], l);
});

t("parseStaffAccess: a server answer is taken as is", () => {
  const raw = { level: "count_only", view: true, count: true, approve: false, report: false, manage: false, cost: false, owner: false };
  assert.deepEqual(sa.parseStaffAccess(raw, false), raw);
  // PostgREST may wrap a scalar jsonb in an array.
  assert.deepEqual(sa.parseStaffAccess([raw], false), raw);
});

t("parseStaffAccess: a plain customer is null (never cost)", () => {
  const raw = { level: null, view: false, count: false, approve: false, report: false, manage: false, cost: false, owner: false };
  assert.equal(sa.parseStaffAccess(raw, false), null);
});

t("parseStaffAccess: error / missing function → managers fall back to 'manager', others null", () => {
  for (const raw of [undefined, null, [], "x", { foo: 1 }]) {
    const m = sa.parseStaffAccess(raw, true);
    assert.equal(m.level, "manager");
    assert.equal(m.cost, false);
    assert.equal(m.owner, false);
    assert.equal(m.manage && m.approve && m.count && m.view && m.report, true);
    assert.equal(sa.parseStaffAccess(raw, false), null);
  }
});

t("parseStaffAccess: non-boolean flags are false", () => {
  const r = sa.parseStaffAccess({ level: "viewer", view: true, cost: "true", owner: 1 }, false);
  assert.equal(r.cost, false);
  assert.equal(r.owner, false);
});

t("needsConfirm: manager tiers and removals ask first", () => {
  assert.equal(sa.needsConfirm(null, "owner"), true);
  assert.equal(sa.needsConfirm("viewer", "manager_full"), true);
  assert.equal(sa.needsConfirm(null, "manager"), true);
  assert.equal(sa.needsConfirm("count_only", "none"), true);
  assert.equal(sa.needsConfirm(null, "none"), false);
  assert.equal(sa.needsConfirm(null, "count_only"), false);
  assert.equal(sa.needsConfirm("count_only", "viewer"), false);
  assert.match(sa.confirmText("דני", "viewer", "none"), /להסיר/);
  assert.match(sa.confirmText("דני", null, "owner"), /בעלים/);
});
t("whoever is removed loses the price quotes too, and the question says so", () => {
  assert.equal(sa.confirmText("דני", "count_only", "none"), "להסיר את כל ההרשאות של דני (ספירת מלאי בלבד)?");
  assert.equal(sa.confirmText("דני", "count_only", "none", "approver"), "להסיר את כל ההרשאות של דני (ספירת מלאי בלבד, הצעות מחיר: מאשר)?");
  assert.match(sa.confirmText("דני", "manager", "count_only", "worker"), /וגם הגישה להצעות המחיר/);
  assert.equal(sa.staffErrorText("QUOTE_FORBIDDEN"), sa.staffErrorText("לבעלים בלבד"));
});

t("staffErrorText maps server errors to Hebrew", () => {
  assert.equal(sa.staffErrorText("STAFF_LAST_OWNER"), "אי אפשר להסיר את הבעלים האחרון.");
  assert.match(sa.staffErrorText("לבעלים בלבד"), /רק בעלים/);
  assert.match(sa.staffErrorText("INV_BAD_INPUT:level"), /לא תקינה/);
  assert.match(sa.staffErrorText("TypeError: Failed to fetch"), /חיבור/);
  assert.match(sa.staffErrorText(undefined), /נכשלה/);
  const rule = "נכנסו לחשבון הזה עם קישור אישי של לקוח, ולכן אי אפשר לתת לו הרשאות. פתחו לעובד חשבון חדש.";
  assert.equal(sa.staffErrorText(rule), rule);
});

t("formatCost", () => {
  assert.equal(sa.formatCost(12.5), "₪12.50");
  assert.equal(sa.formatCost(0), "₪0.00");
  assert.equal(sa.formatCost(null), null);
  assert.equal(sa.formatCost(undefined), null);
  assert.equal(sa.formatCost(NaN), null);
});

console.log(`\n${n} staffAccess tests passed`);
