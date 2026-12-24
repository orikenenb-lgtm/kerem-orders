import { test, expect, devices, type Browser, type Page } from "@playwright/test";
import { BY_SKU, callsOf, mockInventory, newInvState, seedDraftCount, type InvState } from "./mockInventory";

// eslint-disable-next-line @typescript-eslint/no-unused-vars
const { defaultBrowserType: _w, ...IPHONE_13 } = devices["iPhone 13"];
const IGNORED = [/favicon/i, /manifest/i, /font/i, /Failed to load resource/i];

async function open(browser: Browser, baseURL: string | undefined, s: InvState) {
  const context = await browser.newContext({ ...IPHONE_13, locale: "he-IL", baseURL });
  await mockInventory(context, s, "manager");
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("console", (m) => { if (m.type() === "error" && !IGNORED.some((re) => re.test(m.text()))) errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("dialog", (d) => void d.accept());
  return { context, page, errors };
}
const qty = (p: Page) => p.getByTestId("inv-qty");
const card = (p: Page) => p.getByTestId("inv-item-card");
async function wedge(page: Page, code: string) {
  await page.getByTestId("inv-scan-input").focus();
  await page.keyboard.type(code, { delay: 8 });
  await page.keyboard.press("Enter");
}
const saved = (p: Page) => p.getByRole("status").filter({ hasText: "נשמר" });

test("recount a SENT item in a reopened count, approve; repeat (add mode + list edit); approve 3x total", async ({ browser, baseURL }) => {
  const s = newInvState();
  const robot = BY_SKU("6928810168960"); // Rivhit 40
  const id = seedDraftCount(s, [[robot.sku, 42]]);
  const line = () => s.lines.find((l) => l.count_id === id && l.product_id === robot.id)!;
  const { context, page, errors } = await open(browser, baseURL, s);
  await page.goto(`admin/inventory/?count=${id}&view=review`, { waitUntil: "domcontentloaded" });
  await page.getByTestId("inv-approve").click();
  await expect(page.getByTestId("inv-count-status")).toHaveText("הושלם", { timeout: 15_000 });
  const doc1 = line().rivhit_doc_number;
  expect(line().delta).toBe(2);

  // cycle 2: reopen, recount (replace) 50
  await page.getByTestId("inv-reopen").click();
  await expect(page).toHaveURL(/view=count/);
  await wedge(page, robot.sku);
  await expect(page.getByRole("button", { name: "הוספה לכמות" })).toHaveCount(0); // replace-only on a sent line
  await qty(page).fill("50");
  await page.getByRole("button", { name: "שמור והמשך" }).click();
  await expect(saved(page)).toContainText("50");
  await expect(page.getByTestId("inv-verify")).toHaveText("✓ אומת מול רווחית");
  await page.getByRole("button", { name: /סיכום/ }).click();
  await page.getByTestId("inv-approve").click();
  await expect(page.getByTestId("inv-count-status")).toHaveText("הושלם", { timeout: 15_000 });
  expect(line().sync_status).toBe("done");
  expect(line().counted_qty).toBe(50);
  expect(line().delta).toBe(10);
  const doc2 = line().rivhit_doc_number;
  expect(doc2).not.toBe(doc1);

  // cycle 3: reopen; list screen — a done line is editable but NOT deletable
  await page.getByTestId("inv-reopen").click();
  await expect(page).toHaveURL(/view=count/);
  await page.getByRole("button", { name: /רשימה/ }).click();
  await expect(page.getByRole("button", { name: `שינוי הכמות של ${robot.name}` })).toBeVisible();
  await expect(page.getByRole("button", { name: `מחיקת ${robot.name} מהספירה` })).toHaveCount(0);
  // recount from the scan screen: replace only (no "add" on a sent line) -> 55
  await page.getByRole("button", { name: "ספירה", exact: true }).click();
  await wedge(page, robot.sku);
  await expect(page.getByRole("button", { name: "הוספה לכמות" })).toHaveCount(0);
  await qty(page).fill("55");
  await page.getByRole("button", { name: "שמור והמשך" }).click();
  await expect(saved(page)).toContainText("55");
  await page.getByRole("button", { name: /סיכום/ }).click();
  await page.getByTestId("inv-approve").click();
  await expect(page.getByTestId("inv-count-status")).toHaveText("הושלם", { timeout: 15_000 });
  expect(line().counted_qty).toBe(55);
  expect(line().delta).toBe(15); // vs Rivhit 40 captured at count time (mock does not move stock)
  expect(callsOf(s, "inv_approve")).toHaveLength(3);
  expect(callsOf(s, "sync:sync_count").length).toBeGreaterThanOrEqual(3);
  expect(errors).toEqual([]);
  await context.close();
});

test("save: the network drops AFTER the server committed (add mode) → retry must not double the add", async ({ browser, baseURL }) => {
  const s = newInvState();
  const robot = BY_SKU("6928810168960");
  const id = seedDraftCount(s, [[robot.sku, 42]]);
  const { context, page } = await open(browser, baseURL, s);
  // Registered last → tried first: commit like the server would, then lose the answer.
  let dropped = false;
  await context.route(/\/rest\/v1\/rpc\/inv_save_line$/, async (route) => {
    if (dropped) return route.fallback();
    dropped = true;
    const a = route.request().postDataJSON() as { p_product_id: string; p_counted: number };
    const l = s.lines.find((x) => x.count_id === id && x.product_id === a.p_product_id)!;
    Object.assign(l, { counted_qty: a.p_counted, version: l.version + 1, rivhit_baseline_qty: null });
    s.counts.find((c) => c.id === id)!.version++;
    return route.abort("failed");
  });
  await page.goto(`admin/inventory/?count=${id}&view=count`, { waitUntil: "domcontentloaded" });
  await wedge(page, robot.sku);
  await page.getByRole("button", { name: "הוספה לכמות" }).click();
  await qty(page).fill("5");
  await page.getByRole("button", { name: "שמור והמשך" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "השמירה נכשלה" })).toBeVisible();
  expect(s.lines[0].counted_qty).toBe(47); // the server DID save it
  await page.getByRole("alert").filter({ hasText: "השמירה נכשלה" }).getByRole("button", { name: "נסו שוב" }).click();
  await expect(page.getByRole("status").filter({ hasText: "נשמר" })).toContainText("47");
  await expect(page.getByRole("alert").filter({ hasText: "מישהו אחר עדכן" })).toHaveCount(0);
  expect(s.lines[0].counted_qty).toBe(47);
  await context.close();
});

test("two devices on one count: stale new-line save conflicts; stale approve refused then works", async ({ browser, baseURL }) => {
  const s = newInvState();
  const robot = BY_SKU("6928810168960");
  const heli = BY_SKU("6924050751115");
  const id = seedDraftCount(s, [[robot.sku, 42]]);
  const A = await open(browser, baseURL, s);
  const B = await open(browser, baseURL, s);
  await A.page.goto(`admin/inventory/?count=${id}&view=count`, { waitUntil: "domcontentloaded" });
  await B.page.goto(`admin/inventory/?count=${id}&view=count`, { waitUntil: "domcontentloaded" });
  await expect(B.page.getByTestId("inv-counter")).toHaveText("נספר פריט אחד");

  await wedge(A.page, heli.sku);
  await qty(A.page).fill("7");
  await A.page.getByRole("button", { name: "שמור והמשך" }).click();
  await expect(saved(A.page)).toContainText("7");

  // B never saw heli: it opens as a NEW line (no replace/add choice) and conflicts.
  await wedge(B.page, heli.sku);
  await expect(card(B.page)).toBeVisible();
  await expect(B.page.getByTestId("inv-saved-qty")).toHaveCount(0);
  await qty(B.page).fill("3");
  await B.page.getByRole("button", { name: "שמור והמשך" }).click();
  const box = B.page.getByRole("alert").filter({ hasText: "מישהו אחר עדכן" });
  await expect(B.page.getByTestId("inv-conflict-theirs")).toHaveText("7");
  const addOffered = await box.getByRole("button", { name: /להוסיף/ }).count();
  console.log(`two-devices: 'add' offered on a new-line conflict = ${addOffered > 0}`);
  await box.getByRole("button", { name: /להשאיר 7/ }).click();
  expect(s.lines.find((l) => l.product_id === heli.id)!.counted_qty).toBe(7);

  // B on review; A saves meanwhile; B's approve is refused, then works.
  await B.page.getByRole("button", { name: /סיכום/ }).click();
  await expect(B.page.getByTestId("inv-review-table").locator("tbody tr")).toHaveCount(2);
  await wedge(A.page, robot.sku);
  await A.page.getByRole("button", { name: "החלפת הכמות" }).click();
  await qty(A.page).fill("44");
  await A.page.getByRole("button", { name: "שמור והמשך" }).click();
  await expect(saved(A.page)).toContainText("44");
  await B.page.getByTestId("inv-approve").click();
  await expect(B.page.getByRole("alert").filter({ hasText: "הרשימה השתנתה" })).toBeVisible();
  expect(s.counts.find((c) => c.id === id)!.status).toBe("draft");
  await B.page.getByTestId("inv-approve").click();
  await expect(B.page.getByTestId("inv-count-status")).toHaveText("הושלם", { timeout: 15_000 });
  expect(s.lines.find((l) => l.product_id === robot.id)!.counted_qty).toBe(44);
  expect(A.errors).toEqual([]);
  expect(B.errors.filter((e) => !/400/.test(e))).toEqual([]);
  await A.context.close(); await B.context.close();
});

test("list screen: Enter pressed twice quickly saves once (no self-conflict)", async ({ browser, baseURL }) => {
  const s = newInvState();
  const robot = BY_SKU("6928810168960");
  const id = seedDraftCount(s, [[robot.sku, 42]]);
  const { context, page } = await open(browser, baseURL, s);
  await page.goto(`admin/inventory/?count=${id}&view=items`, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: `שינוי הכמות של ${robot.name}` }).click();
  const input = page.getByRole("textbox").last();
  await input.fill("50");
  await input.press("Enter");
  await page.keyboard.press("Enter"); // to wherever the finger is: the field may be gone, the save is quick
  await expect(page.getByRole("status").or(page.getByRole("alert")).first()).toBeVisible();
  await page.waitForTimeout(500);
  const n = callsOf(s, "inv_save_line").length;
  const alertText = await page.getByRole("alert").allTextContents();
  console.log(`items double-enter: inv_save_line calls=${n}; alerts=${JSON.stringify(alertText)}`);
  expect(n).toBe(1);
  await context.close();
});

test("background runner finishes an approved count while counting continues in a new draft", async ({ browser, baseURL }) => {
  const s = newInvState();
  const robot = BY_SKU("6928810168960");
  const heli = BY_SKU("6924050751115");
  const old = seedDraftCount(s, [[robot.sku, 42]]);
  Object.assign(s.counts.find((c) => c.id === old)!, { status: "approved", mode: "simulation" });
  const { context, page, errors } = await open(browser, baseURL, s);
  await page.goto("admin/inventory/", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "ספירה חדשה" }).click();
  await expect(page).toHaveURL(/view=count/);
  await wedge(page, heli.sku);
  await qty(page).fill("9");
  await page.getByRole("button", { name: "שמור והמשך" }).click();
  await expect(saved(page)).toContainText("9");
  await expect.poll(() => s.lines.find((l) => l.count_id === old)!.sync_status, { timeout: 15_000 }).toBe("done");
  expect(s.lines.find((l) => l.product_id === heli.id)!.sync_status).toBe("pending");
  expect(errors).toEqual([]);
  await context.close();
});
