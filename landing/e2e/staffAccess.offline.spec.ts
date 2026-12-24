import { test, expect, devices, type Browser, type Page } from "@playwright/test";
import { BY_SKU, callsOf, mockInventory, newInvState, seedDraftCount, staffAccessFor, type InvState, type TeamMember } from "./mockInventory";
import { USER } from "./mockSupabase";

// Staff access levels (supabase/2026-11-staff-access.sql), proved OFFLINE:
// my_staff_access / team_list / set_staff_level / inv_item_cost are answered
// by mockStaff() in e2e/mockInventory.ts. The UI only mirrors the server.

// eslint-disable-next-line @typescript-eslint/no-unused-vars
const { defaultBrowserType: _webkit, ...IPHONE_13 } = devices["iPhone 13"];
const IGNORED = [/favicon/i, /manifest/i, /font/i, /Failed to load resource/i];

type Role = "manager" | "customer";

async function open(browser: Browser, baseURL: string | undefined, s: InvState, role: Role, phone = true) {
  const context = await browser.newContext({ ...(phone ? IPHONE_13 : { viewport: { width: 1280, height: 900 } }), locale: "he-IL", baseURL });
  await mockInventory(context, s, role);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("console", (m) => { if (m.type() === "error" && !IGNORED.some((re) => re.test(m.text()))) errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  const dialogs = { answer: true, seen: [] as string[] };
  page.on("dialog", (d) => { dialogs.seen.push(d.message()); void (dialogs.answer ? d.accept() : d.dismiss()); });
  return { context, page, errors, dialogs };
}

const withLevel = (level: string | null, over: Partial<NonNullable<InvState["staff"]>> = {}) =>
  newInvState({ staff: { access: staffAccessFor(level), ...over } });

async function wedge(page: Page, code: string) {
  await page.getByTestId("inv-scan-input").focus();
  await page.keyboard.type(code, { delay: 8 });
  await page.keyboard.press("Enter");
}

async function startCount(page: Page) {
  await page.goto("admin/inventory/", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "ספירה חדשה" }).click();
  await expect(page).toHaveURL(/count=[0-9a-f-]{36}&view=count/);
}

const exportButtons = (page: Page) => page.getByRole("button", { name: /אקסל|ייצוא|Excel/ });

test("count_only: scans and saves; no approve, no item edit, no prices, no export", async ({ browser, baseURL }) => {
  const s = withLevel("count_only", { costs: { [BY_SKU("6928810168960").id]: 12.5 } });
  const { context, page, errors } = await open(browser, baseURL, s, "customer");

  // The way in: a header link (they have no /admin).
  await page.goto("catalog/", { waitUntil: "domcontentloaded" });
  await expect(page.locator('header a[href$="/admin/inventory/"], header a[href$="/admin/inventory"]')).toHaveCount(1);
  await expect(page.locator('header a[href$="/admin/"], header a[href$="/admin"]')).toHaveCount(0);

  await startCount(page);
  await expect(page.getByRole("link", { name: "ניהול" })).toHaveCount(0);
  await wedge(page, "6928810168960");
  const card = page.getByTestId("inv-item-card");
  await expect(card).toBeVisible();
  await expect(card.getByRole("button", { name: "עריכת פריט" })).toHaveCount(0);
  await expect(page.getByTestId("inv-cost")).toHaveCount(0);
  await expect(card).not.toContainText("מחיר");
  await page.getByTestId("inv-qty").fill("7");
  await page.getByRole("button", { name: "שמור והמשך" }).click();
  await expect(page.getByText(/נשמר: .* — 7 יח׳/)).toBeVisible();
  expect(callsOf(s, "inv_save_line")).toHaveLength(1);

  await page.getByRole("button", { name: "סיכום", exact: true }).click();
  await expect(page.getByTestId("inv-review-table")).toBeVisible();
  await expect(page.getByTestId("inv-approve")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "ביטול הספירה" })).toHaveCount(0);
  await expect(exportButtons(page)).toHaveCount(0);

  // The list still allows fixing own counts (count = save / delete).
  await page.getByRole("button", { name: /^רשימה/ }).click();
  await expect(page.getByRole("button", { name: /^מחיקת / })).toHaveCount(1);

  expect(callsOf(s, "inv_item_cost")).toHaveLength(0);
  expect(errors).toEqual([]);
  await context.close();
});

test("viewer: sees lines and history read-only, cannot open a count", async ({ browser, baseURL }) => {
  const s = withLevel("viewer");
  const id = seedDraftCount(s, [["6928810168960", 5], ["0071234567892", 9]]);
  const { context, page, errors } = await open(browser, baseURL, s, "customer");

  await page.goto("admin/inventory/", { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("inv-readonly")).toBeVisible();
  await expect(page.getByRole("button", { name: "ספירה חדשה" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "המשך ספירה" })).toHaveCount(0);
  await page.getByRole("button", { name: "צפייה בספירה" }).click();
  await expect(page).toHaveURL(new RegExp(`count=${id}`));
  await expect(page.getByTestId("inv-counter")).toHaveText("נספרו 2 פריטים");
  await expect(page.getByTestId("inv-scan-input")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /סריקת ברקוד/ })).toHaveCount(0);

  await page.getByRole("button", { name: /^רשימה/ }).click();
  await expect(page.getByText("כדור גומי סטיץ איכותי")).toBeVisible();
  await expect(page.getByRole("button", { name: /^שינוי הכמות/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^מחיקת / })).toHaveCount(0);

  await page.getByRole("button", { name: "סיכום", exact: true }).click();
  await expect(page.getByTestId("inv-review-table")).toBeVisible();
  await expect(page.getByTestId("inv-approve")).toHaveCount(0);

  await page.getByRole("button", { name: "היסטוריה" }).click();
  await expect(page.getByRole("button", { name: "היסטוריה" })).toHaveAttribute("aria-current", "page");

  expect(callsOf(s, "inv_open_count")).toHaveLength(0);
  expect(callsOf(s, "inv_save_line")).toHaveLength(0);
  expect(callsOf(s, "inv_delete_line")).toHaveLength(0);
  expect(errors).toEqual([]);
  await context.close();
});

const OWNER_ID = USER.id;
const team = (): TeamMember[] => [
  { user_id: OWNER_ID, full_name: "מנהלת בדיקה", business_name: "כרם", email: "owner@example.com", role: "manager", level: "owner" },
  { user_id: "99999999-0000-4000-8000-000000000001", full_name: "יוסי מחסן", business_name: "", email: "yossi@example.com", role: "customer", level: null },
  { user_id: "99999999-0000-4000-8000-000000000002", full_name: "רינה", business_name: "חנות רינה", email: "rina@example.com", role: "customer", level: "viewer" },
];

test("owner: scanning an item shows photo, name, description, quantity, sale price and cost automatically", async ({ browser, baseURL }) => {
  const product = BY_SKU("6928810168960");
  const s = withLevel("owner", { costs: { [product.id]: 12.5 } });
  s.itemDetails = { [product.id]: { price: 29.9, description: "בובה רכה במיוחד, 30 ס״מ" } };
  const { context, page, errors } = await open(browser, baseURL, s, "manager", false);
  await startCount(page);
  await wedge(page, "6928810168960");
  const card = page.getByTestId("inv-item-card");
  await expect(card.getByTestId("inv-item-photo")).toBeVisible();
  await expect(card.getByRole("heading", { name: product.name })).toBeVisible();
  await expect(card).toContainText("תיאור פריט");
  await expect(card.getByTestId("inv-item-name")).toHaveText(product.name);
  await expect(card).toContainText("כמות רשומה ברווחית");
  await expect(card.getByTestId("inv-price")).toHaveText("מחיר מכירה: ₪29.90");
  await expect(card.getByTestId("inv-cost")).toHaveText("מחיר עלות: ₪12.50");
  await expect(card.getByTestId("inv-desc")).toHaveText("תיאור מורחב: בובה רכה במיוחד, 30 ס״מ");
  expect(errors).toEqual([]);
  await context.close();
});

test("count_only: the same scan asks for neither sale price nor cost nor description", async ({ browser, baseURL }) => {
  const product = BY_SKU("6928810168960");
  const s = withLevel("count_only", { costs: { [product.id]: 12.5 } });
  s.itemDetails = { [product.id]: { price: 29.9, description: "סודי" } };
  const { context, page, errors } = await open(browser, baseURL, s, "customer", false);
  await startCount(page);
  await wedge(page, "6928810168960");
  const card = page.getByTestId("inv-item-card");
  await expect(card).toBeVisible();
  await expect(card.getByTestId("inv-item-photo")).toBeVisible();
  await expect(card.getByTestId("inv-price")).toHaveCount(0);
  await expect(card.getByTestId("inv-cost")).toHaveCount(0);
  await expect(card.getByTestId("inv-desc")).toHaveCount(0);
  expect(callsOf(s, "inv_item_details")).toHaveLength(0);
  expect(callsOf(s, "inv_item_cost")).toHaveLength(0);
  expect(errors).toEqual([]);
  await context.close();
});

test("owner: cost on the item card; team page lists, changes a level, last owner refused", async ({ browser, baseURL }) => {
  const product = BY_SKU("6928810168960");
  const s = withLevel("owner", { costs: { [product.id]: 12.5 }, team: team() });
  const { context, page, errors, dialogs } = await open(browser, baseURL, s, "manager", false);

  await startCount(page);
  await wedge(page, "6928810168960");
  await expect(page.getByTestId("inv-cost")).toHaveText("מחיר עלות: ₪12.50");
  expect(callsOf(s, "inv_item_cost").map((c) => c.args)).toEqual([{ p_product_id: product.id }]);
  await expect(page.getByRole("button", { name: "עריכת פריט" })).toBeVisible();

  // Entry row in ניהול ← קטלוג.
  await page.goto("admin/", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "קטלוג" }).click();
  const link = page.getByRole("link", { name: /ניהול הרשאות/ });
  await expect(link).toBeVisible();
  await link.click();
  await expect(page).toHaveURL(/admin\/team\/?$/);

  const rows = page.getByTestId("team-row");
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0).getByTestId("team-level")).toHaveText("בעלים");
  // Staff first, then everyone else.
  await expect(rows.nth(1).getByTestId("team-level")).toHaveText("צפייה בלבד");
  await expect(rows.nth(2).getByTestId("team-level")).toHaveText("ללא הרשאה");
  await expect(page.getByText("ספירה + אישור:")).toBeVisible();

  // Search narrows the list.
  await page.getByRole("searchbox").fill("יוסי");
  await expect(rows).toHaveCount(1);
  await page.getByLabel("הרשאה של יוסי מחסן").selectOption("count_only");
  await rows.first().getByRole("button", { name: "שמירה" }).click();
  await expect(rows.first().getByRole("status")).toHaveText("נשמר: ספירת מלאי בלבד");
  await expect(rows.first().getByTestId("team-level")).toHaveText("ספירת מלאי בלבד");
  expect(callsOf(s, "set_staff_level").map((c) => c.args)).toEqual([
    { p_user_id: "99999999-0000-4000-8000-000000000001", p_level: "count_only" },
  ]);
  expect(dialogs.seen).toHaveLength(0); // a count level needs no confirmation

  // Removing the last owner: confirmed, then refused by the server.
  await page.getByRole("searchbox").fill("");
  await expect(rows).toHaveCount(3);
  await page.getByLabel("הרשאה של מנהלת בדיקה").selectOption("none");
  await rows.nth(0).getByRole("button", { name: "שמירה" }).click();
  await expect(rows.nth(0).getByRole("alert")).toHaveText("אי אפשר להסיר את הבעלים האחרון.");
  expect(dialogs.seen).toHaveLength(1);
  expect(callsOf(s, "set_staff_level").at(-1)!.args).toEqual({ p_user_id: OWNER_ID, p_level: "none" });
  await expect(rows.nth(0).getByTestId("team-level")).toHaveText("בעלים");

  // Granting a manager tier asks first; "no" sends nothing.
  dialogs.answer = false;
  await page.getByLabel("הרשאה של רינה").selectOption("manager_full");
  await rows.nth(2).getByRole("button", { name: "שמירה" }).click();
  expect(dialogs.seen).toHaveLength(2);
  expect(callsOf(s, "set_staff_level")).toHaveLength(2);

  expect(errors.filter((e) => !/400/.test(e))).toEqual([]);
  await context.close();
});

test("a plain customer reaches neither the stock count nor the team page", async ({ browser, baseURL }) => {
  const s = withLevel(null);
  const { context, page } = await open(browser, baseURL, s, "customer", false);
  await page.goto("catalog/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("header")).toBeVisible();
  await expect(page.locator('header a[href*="/admin/inventory"]')).toHaveCount(0);

  await page.goto("admin/inventory/", { waitUntil: "domcontentloaded" });
  await expect(page).not.toHaveURL(/admin\/inventory/, { timeout: 15_000 });
  await page.goto("admin/team/", { waitUntil: "domcontentloaded" });
  await expect(page).not.toHaveURL(/admin\/team/, { timeout: 15_000 });
  await expect(page.getByTestId("team-row")).toHaveCount(0);

  expect(callsOf(s, "team_list")).toHaveLength(0);
  expect(callsOf(s, "inv_item_cost")).toHaveLength(0);
  expect(s.calls.filter((c) => c.name.startsWith("inv_") || c.name.startsWith("sync:"))).toHaveLength(0);
  await context.close();
});

test("a regular manager: no cost, no team page entry, team page redirects", async ({ browser, baseURL }) => {
  const s = withLevel("manager", { costs: { [BY_SKU("6928810168960").id]: 12.5 }, team: team() });
  const { context, page, errors } = await open(browser, baseURL, s, "manager", false);

  await startCount(page);
  await wedge(page, "6928810168960");
  await expect(page.getByTestId("inv-item-card")).toBeVisible();
  await expect(page.getByRole("button", { name: "עריכת פריט" })).toBeVisible();
  await expect(page.getByTestId("inv-cost")).toHaveCount(0);
  await expect(page.getByText(/מחיר עלות/)).toHaveCount(0);

  await page.goto("admin/", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "קטלוג" }).click();
  await expect(page.getByRole("link", { name: /פתיחת ספירת מלאי/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /ניהול הרשאות/ })).toHaveCount(0);

  await page.goto("admin/team/", { waitUntil: "domcontentloaded" });
  await expect(page).not.toHaveURL(/admin\/team/, { timeout: 15_000 });
  await expect(page).toHaveURL(/admin\/?$/);

  expect(callsOf(s, "inv_item_cost")).toHaveLength(0);
  expect(callsOf(s, "team_list")).toHaveLength(0);
  expect(errors).toEqual([]);
  await context.close();
});
