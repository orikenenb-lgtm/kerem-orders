import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { mockSupabase, SESSION, USER } from "./mockSupabase";

// The way in: registration, sign-in, "לקוח קיים", forgot and reset. On a phone, OFFLINE.
//
// What must never happen here: a registration that did not happen and looks as if it did, a right phone number that is
// refused, a refusal that nobody sees, and text that a field shows and the site does not know.
//
// The test build has no captcha key, the live one has. `captcha: true` gives the page one while it starts (the code reads
// process.env, and the browser's process is ours), so React draws the form anew: tests about the HTML before the code
// go without it.

// Some tests open ten pages: seconds on an idle machine, a minute on a very busy one.
test.describe.configure({ timeout: 120_000 });

const PHONE = { viewport: { width: 393, height: 786 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2, locale: "he-IL" };
const SMALL = { ...PHONE, viewport: { width: 320, height: 640 } };
const COMPUTER = { viewport: { width: 1440, height: 900 }, locale: "he-IL" };
const FAILED = "פתיחת החשבון נכשלה. נסו שוב בעוד רגע.";

type Answer = { status?: number; json?: unknown; text?: string } | "no network";
type World = {
  context: BrowserContext;
  page: Page;
  /** What signup, rivhit-express, token, recover and user answer. Not said = the mock's friendly answer. */
  answers: Record<string, Answer>;
  sent: { what: string; body: Record<string, unknown> }[];
  /** How often the file of the captcha was asked for, and how many times in a row it does not come. */
  captcha: { asked: number; missing: number };
  errors: string[];
};

/** The widget: a frame of its real size, and a token right away. */
const WIDGET = `window.turnstile = {
  render(el, o) { el.innerHTML = '<iframe title="captcha" srcdoc="" style="border:0;display:block;width:' + (o.size === "compact" ? "150px;height:140px" : "300px;height:65px") + '"></iframe>'; setTimeout(() => o.callback("solved"), 30); return "w"; },
  reset() {}, remove() {},
};`;

async function world(browser: Browser, baseURL: string | undefined, { screen = PHONE as object, captcha = true } = {}): Promise<World> {
  const context = await browser.newContext({ baseURL, serviceWorkers: "block", ...screen });
  const w: World = { context, page: null!, answers: {}, sent: [], captcha: { asked: 0, missing: 0 }, errors: [] };
  await mockSupabase(context, { rocket: true });
  await context.route(/\/(functions|auth)\/v1\/(signup|rivhit-express|token|recover|user)\b/, async (route) => {
    const req = route.request(), what = new URL(req.url()).pathname.split("/").pop()!;
    if (req.method() === "OPTIONS") return route.fallback();
    w.sent.push({ what, body: (req.postDataJSON() ?? {}) as Record<string, unknown> });
    const a = w.answers[what];
    if (a === "no network") return route.abort("internetdisconnected");
    if (!a) return route.fallback();
    return route.fulfill({ status: a.status ?? 200, ...(a.text === undefined ? { json: a.json } : { contentType: "text/html", body: a.text }) });
  });
  await context.route(/challenges\.cloudflare\.com/, (route) => {
    w.captcha.asked++;
    return w.captcha.missing-- > 0 ? route.abort() : route.fulfill({ contentType: "application/javascript", body: WIDGET });
  });
  if (captcha) await context.addInitScript(() => { (window as unknown as { process: unknown }).process = { env: { NEXT_PUBLIC_TURNSTILE_SITE_KEY: "e2e" } }; });
  w.page = await context.newPage();
  // 418: the key above is not in the HTML.
  w.page.on("pageerror", (e) => { if (!/#418|Hydration/.test(e.message)) w.errors.push(e.message); });
  return w;
}
const bodies = (w: World, what: string) => w.sent.filter((s) => s.what === what).map((s) => s.body);

const field = (page: Page, k: string) => page.locator(`main [data-k="${k}"]`);
const send = (page: Page) => page.locator("main form button[type=submit]");
const refusal = (page: Page) => page.locator("main [role=alert]");
/** On the screen, and not under the bar at the top. */
const seen = (l: Locator) => l.evaluate((el) => { const r = el.getBoundingClientRect(), top = document.querySelector("header")!.getBoundingClientRect().bottom; return r.top >= top && r.bottom <= innerHeight; });
/** Puts text into a field the way some password managers do: nobody is told. */
const quietly = (l: Locator, text: string) => l.evaluate((el, t) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, t); }, text);
/** The page without its code, until the returned function is called. */
async function beforeTheCode(w: World, path: string): Promise<() => void> {
  let go = () => {};
  const gate = new Promise<void>((ok) => { go = ok; });
  await w.context.route(/_next\/static\/chunks\/.*\.js/, async (route) => { await gate; await route.continue().catch(() => undefined); });
  await w.page.goto(path, { waitUntil: "commit" });
  await expect(send(w.page)).toBeAttached();
  return go;
}

const DANA = { business_name: "צעצועי הגליל", full_name: "דנה לוי", phone: "+972 50-123-4567", email: "Dana@Example.com", vat_number: "51-412345-6", city: "עכו", street: "הרצל", house_number: "5", password: "Toys-2026!", password2: "Toys-2026!" };
/** The form with everything in it. The captcha is solved = the code is there, and the form is not drawn anew any more. */
async function register(page: Page) {
  await page.goto("register/");
  await expect(send(page)).toBeEnabled();
  for (const [k, v] of Object.entries(DANA)) await field(page, k).fill(v);
}
const storage = (page: Page, key: string) => page.evaluate((k) => localStorage.getItem(k), key);

test.describe("registration", () => {
  test("one that did not happen never looks as if it did, and what he typed stays", async ({ browser, baseURL }) => {
    const w = await world(browser, baseURL), { page } = w;
    await register(page);
    const nothing: [string, Answer, string][] = [
      ["the function does not start", { status: 503, json: { code: "BOOT_ERROR", message: "Function failed to start (please check logs)" } }, FAILED],
      ["it is overloaded", { status: 546, json: { code: "WORKER_LIMIT", message: "Function failed due to not having enough compute resources (please check logs)" } }, FAILED],
      ["it is missing", { status: 404, json: { code: "NOT_FOUND", message: "Requested function was not found" } }, FAILED],
      ["500 without JSON", { status: 500, text: "oops" }, FAILED],
      ["200 with nothing in it", { status: 200, json: {} }, FAILED],
      ["the page of some WiFi", { status: 200, text: "<html>Welcome</html>" }, FAILED],
      ["English", { status: 400, json: { error: "Database error creating new user" } }, FAILED],
      ["a reason", { status: 400, json: { error: "האימייל הזה כבר רשום — אפשר להתחבר ישירות." } }, "האימייל הזה כבר רשום — אפשר להתחבר ישירות."],
      ["no network", "no network", "שגיאת רשת. בדקו את החיבור ונסו שוב."],
    ];
    for (const [name, answer, text] of nothing) {
      w.answers.signup = answer;
      await expect(send(page), "a new captcha token").toBeEnabled();
      await send(page).click();
      await expect(refusal(page), name).toHaveText(text);
      expect(await seen(refusal(page)), `${name}: where he looks`).toBe(true);
      await expect(page.getByText("החשבון נפתח"), name).toHaveCount(0);
      expect(await field(page, "email").inputValue(), name).toBe(DANA.email);
      expect(await field(page, "password").inputValue(), name).toBe(DANA.password);
    }
    expect(bodies(w, "token"), "nobody was signed in").toHaveLength(0);
    await expect.poll(() => storage(page, "kt_reg_draft"), "the draft waits").toContain(DANA.business_name);
    // He comes back another time: all of it is in the fields again, only the passwords are not.
    await page.reload();
    for (const [k, v] of Object.entries(DANA)) await expect(field(page, k), `the draft: ${k}`).toHaveValue(k.startsWith("password") ? "" : v);
    for (const k of ["password", "password2"]) await field(page, k).fill(DANA.password);
    // And then it works.
    w.answers.signup = { json: { ok: true, role: "customer" } };
    await expect(send(page)).toBeEnabled();
    await send(page).click();
    await expect(page).toHaveURL(/\/catalog\/$/);
    expect(w.errors).toEqual([]);
    await w.context.close();
  });

  test("a real one: signed in at once, plain digits sent, nothing of him left for the next person", async ({ browser, baseURL }) => {
    const w = await world(browser, baseURL), { page } = w;
    w.answers.signup = { json: { ok: true, role: "customer" } };
    await register(page);
    await send(page).click();
    await expect(page).toHaveURL(/\/catalog\/$/);
    const { password2, ...typed } = DANA;
    expect(bodies(w, "signup")).toEqual([{ ...typed, phone: "0501234567", vat_number: "514123456", zip_code: "", delivery_notes: "", turnstileToken: "solved" }]);
    expect(bodies(w, "token")[0]).toMatchObject({ email: "dana@example.com", password: password2 });
    for (const key of ["kt_last_email", "kt_reg_draft"]) expect(await storage(page, key), key).toBeNull();
    await w.context.close();
  });

  test("the account is there and only the sign-in failed: he is told, and the sign-in tab knows his email", async ({ browser, baseURL }) => {
    const w = await world(browser, baseURL), { page } = w;
    w.answers.signup = { json: { ok: true, role: "customer" } };
    w.answers.token = { status: 500, json: { code: 500, msg: "Internal Server Error" } };
    await register(page);
    await field(page, "business_name").fill("צעצועי הגליל 2"); // and presses at once
    await send(page).click();
    await expect(page.getByText("החשבון נפתח עבור")).toBeVisible();
    await page.waitForTimeout(600); // longer than a draft takes
    expect(await storage(page, "kt_reg_draft"), "a draft that was still on its way").toBeNull();
    await page.getByRole("button", { name: "מעבר להתחברות" }).click();
    await expect(field(page, "email")).toHaveValue("dana@example.com");
    expect(await storage(page, "kt_last_email")).toBeNull();
    await w.context.close();
  });

  test("a right phone is never refused: +972 as Chrome fills it in, dots, a landline, 1-700", async ({ browser, baseURL }) => {
    const w = await world(browser, baseURL), { page } = w;
    w.answers.signup = { status: 400, json: { error: "האימייל הזה כבר רשום — אפשר להתחבר ישירות." } };
    await register(page);
    for (const [typed, kept] of [["+972501234567", "0501234567"], ["050.123.4567", "0501234567"], ["04-6321234", "046321234"], ["+972 4-632-1234", "046321234"], ["1-700-123-456", "1700123456"]]) {
      // The events of Chrome's own autofill, in its order: it leaves the field in the same breath.
      await field(page, "phone").evaluate((el, t) => {
        el.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, t);
        for (const e of ["input", "change"]) el.dispatchEvent(new Event(e, { bubbles: true }));
        el.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      }, typed);
      await expect(field(page, "phone"), typed).not.toHaveAttribute("aria-invalid");
      await expect(send(page)).toBeEnabled();
      const before = bodies(w, "signup").length;
      await send(page).click();
      await expect.poll(() => bodies(w, "signup").length, typed).toBe(before + 1);
      expect(bodies(w, "signup").at(-1)!.phone, typed).toBe(kept);
      await expect(refusal(page)).toHaveText(/כבר רשום/);
    }
    // A digit is missing: that is a slip, and it is said while he is still there.
    await field(page, "phone").fill("050-123-456");
    await field(page, "email").focus();
    await expect(page.getByText("מספר טלפון לא תקין — כתבו מספר מלא, למשל 0501234567")).toBeVisible();
    await w.context.close();
  });

  test("a draft that came back: what he empties stays empty", async ({ browser, baseURL }) => {
    const w = await world(browser, baseURL), { page } = w;
    await page.goto("accessibility/");
    await page.evaluate((d) => localStorage.setItem("kt_reg_draft", JSON.stringify(d)), { ...DANA, zip_code: "2412345", delivery_notes: "להשאיר במחסן" });
    await page.goto("register/");
    await expect(field(page, "delivery_notes")).toHaveValue("להשאיר במחסן");
    await expect(field(page, "password"), "a password is never kept, and never comes from there").toHaveValue("");
    for (const k of ["zip_code", "delivery_notes"]) await field(page, k).fill("");
    await expect.poll(() => storage(page, "kt_reg_draft")).toContain('"zip_code":"","delivery_notes":""');
    await page.getByRole("tab", { name: "התחברות" }).click();
    await page.getByRole("tab", { name: "פתיחת חשבון" }).click();
    await expect(field(page, "city")).toHaveValue("עכו");
    for (const k of ["zip_code", "delivery_notes"]) await expect(field(page, k), k).toHaveValue("");
    await w.context.close();
  });

  test("an address that was copied with a mark nobody sees is not refused", async ({ browser, baseURL }) => {
    const w = await world(browser, baseURL), { page } = w;
    w.answers.signup = { status: 400, json: { error: "האימייל הזה כבר רשום — אפשר להתחבר ישירות." } };
    await register(page);
    await field(page, "email").fill("");
    await field(page, "email").evaluate((el) => { el.focus(); document.execCommand("insertText", false, "\u200fDana@Example.com\u200e"); });
    await send(page).click();
    await expect.poll(() => bodies(w, "signup").at(-1)?.email).toBe("Dana@Example.com");
    await w.context.close();
  });

  test("something wrong far above the button: the page goes there, and nothing is sent", async ({ browser, baseURL }) => {
    const w = await world(browser, baseURL), { page } = w;
    const wrong: [Partial<typeof DANA>, keyof typeof DANA, string][] = [
      [{ phone: "050-123-456" }, "phone", "מספר טלפון לא תקין — כתבו מספר מלא, למשל 0501234567"],
      [{ vat_number: "אין" }, "vat_number", "מספר לא תקין — צריך 9 ספרות"],
      [{ vat_number: "51412345" }, "vat_number", "מספר לא תקין — צריך 9 ספרות"],
      [{ house_number: "  " }, "house_number", "צריך למלא מספר בית"],
      [{ password2: "Toys-2025!" }, "password2", "הסיסמאות אינן תואמות — בדקו את שני השדות"],
    ];
    await register(page);
    for (const [slip, k, text] of wrong) {
      for (const [f, v] of Object.entries({ ...DANA, ...slip })) await field(page, f).fill(v);
      await send(page).scrollIntoViewIfNeeded();
      await send(page).click();
      await expect(field(page, k), text).toBeFocused();
      await expect.poll(() => seen(page.getByText(text)), { message: text }).toBe(true);
      expect(await seen(field(page, k)), text).toBe(true);
    }
    expect(bodies(w, "signup")).toEqual([]);
    // Put right, the red line goes at once.
    await field(page, "password2").fill(DANA.password);
    await expect(page.getByText("הסיסמאות אינן תואמות — בדקו את שני השדות")).toHaveCount(0);
    // And not only when he leaves the field: he does that by pressing the button, and the page must not move away under his finger.
    w.answers.signup = { status: 400, json: { error: "האימייל הזה כבר רשום — אפשר להתחבר ישירות." } };
    await field(page, "house_number").fill(" ");
    await send(page).click();
    await expect(page.getByText("צריך למלא מספר בית")).toBeVisible();
    await field(page, "house_number").press("End");
    await field(page, "house_number").pressSequentially("7");
    await expect(page.getByText("צריך למלא מספר בית")).toHaveCount(0);
    const at = await send(page).evaluate((b) => { scrollBy(0, b.getBoundingClientRect().bottom - innerHeight + 16); const r = b.getBoundingClientRect(); return [r.left + r.width / 2, r.bottom - 8]; });
    await page.touchscreen.tap(at[0], at[1]);
    await expect.poll(() => bodies(w, "signup").map((b) => b.house_number)).toEqual([" 7"]);
    await w.context.close();
  });

  test("the file of the captcha did not come once: it is asked for again by itself, and he can register", async ({ browser, baseURL }) => {
    const w = await world(browser, baseURL), { page } = w;
    w.captcha.missing = 1;
    await page.goto("register/");
    await expect(page.getByText("אימות האבטחה לא הצליח — מנסים שוב.")).toBeVisible();
    for (const [k, v] of Object.entries(DANA)) await field(page, k).fill(v);
    await expect(send(page)).toBeDisabled();
    await expect(send(page)).toBeEnabled({ timeout: 8000 });
    expect(await field(page, "password").inputValue(), "without loading the page again").toBe(DANA.password);
    expect(w.captcha.asked).toBe(2);
    // Another tab and back: the file is here, nobody asks for it once more.
    await page.getByRole("tab", { name: "התחברות" }).click();
    await page.getByRole("tab", { name: "פתיחת חשבון" }).click();
    await expect(send(page)).toBeEnabled();
    expect(w.captcha.asked).toBe(2);
    await w.context.close();
  });

  test("the captcha does not make the page wider than a small phone", async ({ browser, baseURL }) => {
    for (const [width, frame] of [[320, 150], [360, 300], [393, 300]]) {
      const w = await world(browser, baseURL, { screen: { ...PHONE, viewport: { width, height: 700 } } });
      await w.page.goto("register/");
      await expect(send(w.page)).toBeEnabled();
      expect(await w.page.evaluate(() => [document.querySelector("main iframe")!.getBoundingClientRect().width, document.querySelector("[class*=card]")!.getBoundingClientRect().right <= innerWidth, document.documentElement.scrollWidth <= innerWidth]), `${width}`).toEqual([frame, true, true]);
      await w.context.close();
    }
  });

  test("the browser saves the password under his email, not under the postal code", async ({ browser, baseURL }) => {
    const w = await world(browser, baseURL), { page } = w;
    await register(page);
    await field(page, "zip_code").fill("2412345");
    // Chrome takes the field that is marked, or else the last text field before the password (tried with the real one).
    expect(await page.evaluate(() => [...document.querySelectorAll<HTMLInputElement>("main form input")].filter((i) => i.autocomplete === "username").map((i) => [i.value, i.offsetParent === null, Boolean(i.compareDocumentPosition(document.querySelector("main input[type=password]")!) & Node.DOCUMENT_POSITION_FOLLOWING)]))).toEqual([[DANA.email, true, true]]);
    await w.context.close();
  });
});

test.describe("what the fields show is what the site knows", () => {
  test("typed before the code of the page is there: it stays, and it is sent", async ({ browser, baseURL }) => {
    for (const [path, texts] of [["register/", { business_name: DANA.business_name, email: DANA.email, password: DANA.password }], ["login/", { email: "dana@example.com", password: "secret-1" }], ["forgot/", { email: "dana@example.com" }]] as [string, Record<string, string>][]) {
      const w = await world(browser, baseURL, { captcha: false }), { page } = w;
      // A draft from another day: it fills what is empty, and nothing else.
      await w.context.addInitScript(() => localStorage.setItem("kt_reg_draft", JSON.stringify({ business_name: "שם ישן", city: "עכו" })));
      const go = await beforeTheCode(w, path);
      for (const [k, v] of Object.entries(texts)) await field(page, k).fill(v);
      go();
      // The tabs work = the code is there.
      await expect(async () => { await page.getByRole("tab", { name: "לקוח קיים" }).focus(); await page.keyboard.press("Shift"); expect(await page.evaluate(() => Object.keys(document.querySelector("main form")!).some((k) => k.startsWith("__react")))).toBe(true); }).toPass();
      for (const [k, v] of Object.entries(texts)) await expect(field(page, k), `${path} ${k}`).toHaveValue(v);
      if (path === "register/") await expect(field(page, "city")).toHaveValue("עכו");
      else {
        await send(page).click();
        await expect.poll(() => w.sent.at(-1)?.body.email, path).toBe("dana@example.com");
      }
      expect(w.errors).toEqual([]);
      await w.context.close();
    }
  });

  test("pressed before the code is there: the page does not load again, and the text stays", async ({ browser, baseURL }) => {
    for (const path of ["login/", "forgot/"]) {
      const w = await world(browser, baseURL), { page } = w;
      w.answers.token = { status: 400, json: { code: 400, error_code: "invalid_credentials", msg: "Invalid login credentials" } }; // he stays here
      const go = await beforeTheCode(w, path);
      await field(page, "email").fill("dana@example.com");
      if (path === "login/") await field(page, "password").fill("secret-1");
      await page.evaluate(() => { (window as unknown as { same: boolean }).same = true; });
      await send(page).click();
      go();
      // Now it answers: pressed again until something was sent, and not once more.
      await expect(async () => {
        if (!w.sent.length) await send(page).click({ timeout: 2000 });
        await expect.poll(() => w.sent.length, { timeout: 2000 }).toBeGreaterThan(0);
      }).toPass();
      expect(w.sent[0].body.email, path).toBe("dana@example.com");
      expect(await page.evaluate(() => (window as unknown as { same?: boolean }).same), `${path}: the same page`).toBe(true);
      await w.context.close();
    }
  });

  test("filled in without telling anybody, as some password managers do: it stays when the page draws itself again, and it is sent", async ({ browser, baseURL }) => {
    const { password2, ...dana } = DANA;
    // The form, what is filled in, the field where he then types the last digit himself, and what is sent.
    const forms: [path: string, texts: Record<string, string>, typed: string, what: string, body: Record<string, unknown> | null][] = [
      ["login/", { email: " 050-123-456", password: "secret-1" }, "email", "token", { email: "t501234567@phone.kerem-toys.invalid", password: "secret-1" }],
      ["forgot/", { email: " 050-123-456" }, "email", "recover", null],
      ["login/?tab=express", { ident: "51412345", first: "דנה", last: "לוי" }, "ident", "rivhit-express", { action: "lookup", ident: "514123457" }],
      ["register/", { ...DANA, phone: "050-123-456" }, "phone", "signup", { ...dana, password: password2, phone: "0501234567", vat_number: "514123456" }],
    ];
    for (const [path, texts, typed, what, body] of forms) {
      const w = await world(browser, baseURL), { page } = w;
      Object.assign(w.answers, {
        token: { status: 400, json: { code: 400, error_code: "invalid_credentials", msg: "Invalid login credentials" } },
        signup: { status: 400, json: { error: "האימייל הזה כבר רשום — אפשר להתחבר ישירות." } },
        "rivhit-express": { json: { status: "not_found" } },
      });
      // An answer that comes late (another minimum order) draws the page again, and so does what he types.
      let answer = () => {};
      const late = new Promise<void>((ok) => { answer = ok; });
      await w.context.route(/\/rest\/v1\/site_settings/, async (route) => { await late; await route.fulfill({ json: [{ key: "min_order_total", value: "2800" }] }); });
      await page.goto(path);
      await expect(field(page, typed)).toBeVisible();
      await expect(send(page)).toBeEnabled();
      for (const [k, v] of Object.entries(texts)) await quietly(field(page, k), v);
      answer();
      await expect(page.getByRole("complementary")).toContainText("2,800");
      await field(page, typed).press("End");
      await field(page, typed).pressSequentially("7");
      for (const [k, v] of Object.entries(texts)) await expect(field(page, k), `${path} ${k}`).toHaveValue(k === typed ? `${v}7` : v);
      await send(page).click();
      if (body) await expect.poll(() => bodies(w, what)[0], path).toMatchObject(body);
      else await expect(refusal(page)).toContainText("לחשבון שנפתח עם מספר טלפון אין קישור באימייל");
      if (path === "login/") {
        await expect(refusal(page)).toBeVisible();
        for (const [k, v] of Object.entries(texts)) await expect(field(page, k), `refused, and still there: ${k}`).toHaveValue(k === typed ? `${v}7` : v);
      }
      expect(w.errors).toEqual([]);
      await w.context.close();
    }
  });
});

test.describe("signing in", () => {
  test("a phone that is not known: he is told to try his email, not that the email is wrong", async ({ browser, baseURL }) => {
    const w = await world(browser, baseURL), { page } = w;
    w.answers.token = { status: 400, json: { code: 400, error_code: "invalid_credentials", msg: "Invalid login credentials" } };
    await page.goto("login/");
    for (const [typed, text] of [["050-123-4567", "מספר הטלפון או הסיסמה שגויים. נרשמתם עם אימייל? הקלידו את האימייל במקום הטלפון."], ["dana@example.com", "אימייל או סיסמה שגויים. נסו שוב."]]) {
      await field(page, "email").fill(typed);
      await field(page, "password").fill("secret-1");
      await send(page).click();
      await expect(refusal(page)).toHaveText(text);
      expect(await seen(refusal(page))).toBe(true);
    }
    // A filter or the WiFi answers in place of our server: he has no link, and is not told of an old one.
    for (const status of [200, 418]) {
      w.answers.token = { status, text: "<!doctype html><html>Blocked</html>" };
      await send(page).click();
      await expect(refusal(page), `${status}`).toHaveText("שגיאת רשת. בדקו את החיבור ונסו שוב.");
    }
    await w.context.close();
  });

  test("a password that is shown reads as it was typed, on every form", async ({ browser, baseURL }) => {
    const w = await world(browser, baseURL), { page } = w;
    await page.goto("login/");
    const pw = field(page, "password");
    await page.getByRole("button", { name: "הצגת הסיסמה" }).click();
    for (const [text, direction] of [["Toys-2026!", "ltr"], ["(abc)123!", "ltr"], ["2026!", "ltr"], ["שלום-2026!", "rtl"]]) {
      await pw.fill(text);
      expect(await pw.evaluate((el) => getComputedStyle(el).direction), text).toBe(direction);
    }
    // The keyboard of the phone must not touch it while it is an ordinary text field, and the button is not on the text.
    await expect(pw).toHaveAttribute("autocapitalize", "none");
    await pw.fill("x".repeat(80));
    expect(await pw.evaluate((el) => { const s = getComputedStyle(el), b = el.parentElement!.querySelector("button")!.getBoundingClientRect(); return [s.textAlign, el.getBoundingClientRect().left + parseFloat(s.paddingLeft) >= b.right, b.height >= 44]; })).toEqual(["right", true, true]);
    await w.context.close();
  });

  test("his sign-in was over: he is told so, and that the cart waits", async ({ browser, baseURL }) => {
    const w = await world(browser, baseURL), { page } = w;
    await page.goto("login/");
    const notice = page.getByText("ההתחברות הסתיימה. התחברו שוב — העגלה שלכם שמורה.");
    await expect(notice).toHaveCount(0);
    await page.goto("login/?ended=1");
    await expect(notice).toBeVisible();
    // The way the catalogue does it: inside the site, without loading a page.
    await page.goto("accessibility/");
    await page.evaluate(() => (window as unknown as { next: { router: { replace(to: string): void } } }).next.router.replace("/login?ended=1"));
    await expect(notice).toBeVisible();
    await w.context.close();
  });

  test("a link at the end of a form opens the other one at its beginning, not in the footer", async ({ browser, baseURL }) => {
    for (const screen of [PHONE, SMALL]) {
      // Without the key: a press before the code is there is kept for its button (AutoUpdate.tsx), if the button stays.
      const w = await world(browser, baseURL, { screen, captcha: false }), { page } = w;
      for (const [from, link, title] of [["register/", "להתחברות", "התחברות"], ["login/", "פתיחת חשבון", "פתיחת חשבון"], ["login/?tab=express", "פתיחת חשבון", "פתיחת חשבון"], ["login/", "שכחתם סיסמה?", "איפוס סיסמה"], ["forgot/", "להתחברות", "התחברות"]]) {
        await page.goto(from);
        await page.locator("#auth-panel").getByRole("button", { name: link, exact: true }).click();
        await expect.poll(() => seen(page.getByRole("heading", { name: title, exact: true })), { message: `${screen.viewport.width}: ${from} -> ${link}` }).toBe(true);
      }
      await w.context.close();
    }
  });

  test("the tabs stay where they are, on every screen of a computer", async ({ browser, baseURL }) => {
    for (const viewport of [COMPUTER.viewport, { width: 1920, height: 1080 }]) {
      const w = await world(browser, baseURL, { screen: { ...COMPUTER, viewport } }), { page } = w;
      await page.goto("login/");
      const at: number[] = [];
      for (const name of ["התחברות", "לקוח קיים", "פתיחת חשבון", "שכחתי סיסמה"]) {
        await page.getByRole("tab", { name }).click();
        await page.evaluate(() => scrollTo(0, 0));
        await page.waitForTimeout(450); // the card rises when it comes
        at.push(Math.round((await page.getByRole("tab", { name }).boundingBox())!.y));
      }
      expect(new Set(at).size, `${viewport.width}: ${at}`).toBe(1);
      // The background runs on to the footer.
      expect(await page.evaluate(() => Math.round(document.querySelector("body footer")!.getBoundingClientRect().top - document.querySelector("main")!.getBoundingClientRect().bottom))).toBe(0);
      await w.context.close();
    }
  });
});

test.describe("לקוח קיים", () => {
  const search = async (page: Page, ident: string) => {
    for (const [k, v] of [["ident", ident], ["first", "דנה"], ["last", "לוי"]]) await field(page, k).fill(v);
    await expect(send(page)).toBeEnabled();
    await send(page).click();
  };

  test("one business was found: which one is written there, and the phone is the whole one he will sign in with", async ({ browser, baseURL }) => {
    const w = await world(browser, baseURL), { page } = w;
    w.answers["rivhit-express"] = { json: { status: "found", options: [{ ticket: "t1", label: "צע••• הצ•••", city: "" }] } };
    await page.goto("login/?tab=express");
    await search(page, "+972 50-123-4567");
    await expect(page.getByText("העסק: צע••• הצ•••")).toBeVisible();
    await expect(field(page, "phone")).toHaveValue("0501234567");
    // A digit is missing: the account was opened under a number that is not his.
    w.answers["rivhit-express"] = { json: { ok: true, login_email: "t501234567@phone.kerem-toys.invalid" } };
    await field(page, "phone").fill("050-123456");
    await field(page, "password").fill("secret-1");
    await send(page).click();
    await expect(refusal(page)).toHaveText("הקלידו מספר טלפון מלא, למשל 0501234567 — איתו תתחברו.");
    expect(bodies(w, "rivhit-express")).toHaveLength(1);
    await field(page, "phone").fill("+972501234567");
    await send(page).click();
    await expect(page).toHaveURL(/\/catalog\/$/);
    expect(bodies(w, "rivhit-express")[1]).toEqual({ action: "create", ticket: "t1", first_name: "דנה", last_name: "לוי", phone: "0501234567", password: "secret-1" });
    await w.context.close();
  });

  test("a ח״פ is not taken for his phone, and a name is asked for before the search", async ({ browser, baseURL }) => {
    const w = await world(browser, baseURL), { page } = w;
    w.answers["rivhit-express"] = { json: { status: "found", options: [{ ticket: "t1", label: "צע•••", city: "" }] } };
    await page.goto("login/?tab=express");
    await field(page, "last").fill("  ");
    await field(page, "first").fill("דנה");
    await field(page, "ident").fill("514123456");
    await expect(send(page)).toBeEnabled();
    await send(page).click();
    await expect(refusal(page)).toHaveText("מלאו שם פרטי ושם משפחה.");
    expect(bodies(w, "rivhit-express")).toEqual([]);
    // Nor a ת״ז that looks like a landline: the account would be opened under it.
    for (const [ident, asked] of [["034567890", "034567890"], ["\u200f00972-50-1234567", "+972-50-1234567"], ["514123456", "514123456"]]) {
      await search(page, ident);
      await expect(field(page, "phone"), ident).toHaveValue(asked.startsWith("+") ? "0501234567" : "");
      expect(bodies(w, "rivhit-express").at(-1)!.ident, "what the server can read").toBe(asked);
      if (ident !== "514123456") await page.getByRole("button", { name: "זה לא העסק שלי" }).click();
    }
    // Twenty minutes later the server asks to search again: he is back where he can.
    w.answers["rivhit-express"] = { status: 400, json: { error: "עבר יותר מדי זמן מהחיפוש. חפשו שוב." } };
    await field(page, "phone").fill("0501234567");
    await field(page, "password").fill("secret-1");
    await send(page).click();
    await expect(refusal(page)).toHaveText("עבר יותר מדי זמן מהחיפוש. חפשו שוב.");
    await expect(field(page, "ident")).toHaveValue("514123456");
    await expect(send(page)).toBeEnabled();
    await w.context.close();
  });

  test("the answer comes with its whole title, also when it is higher than the phone", async ({ browser, baseURL }) => {
    const two = [{ ticket: "a", label: "צע••• הצ•••", city: "חיפה" }, { ticket: "b", label: "מת••• וע•••", city: "קריית אתא" }];
    for (const screen of [PHONE, SMALL]) for (const json of [{ status: "not_found" }, { status: "already_linked" }, { status: "blocked" }, { status: "found", options: two.slice(1) }, { status: "found", options: two }]) {
      const w = await world(browser, baseURL, { screen }), { page } = w;
      w.answers["rivhit-express"] = { json };
      await page.goto("login/?tab=express");
      await search(page, "514123456");
      await expect(field(page, "ident")).toHaveCount(0);
      const what = `${screen.viewport.width} ${JSON.stringify(json).slice(0, 60)}`;
      await expect.poll(() => seen(page.getByRole("heading", { name: "כניסה ללקוחות קיימים" })), { message: what }).toBe(true);
      // Nothing is cut by the bar: what is above the title is all of it behind the bar, or all of it in sight.
      expect(await page.evaluate(() => { const r = document.querySelector("[role=tablist]")!.getBoundingClientRect(), bar = document.querySelector("header")!.getBoundingClientRect().bottom; return r.bottom <= bar || r.top >= bar; }), what).toBe(true);
      await w.context.close();
    }
  });
});

test.describe("a forgotten password", () => {
  test("a slip in the address is said, a phone gets our number to press, and nothing is sent for either", async ({ browser, baseURL }) => {
    const w = await world(browser, baseURL, { screen: SMALL }), { page } = w;
    await page.goto("forgot/");
    for (const [typed, text] of [["dana", "הקלידו כתובת אימייל מלאה או מספר טלפון מלא."], ["dana@", "כתובת האימייל אינה תקינה. בדקו אותה ונסו שוב."], ["dana@gmail", "כתובת האימייל אינה תקינה. בדקו אותה ונסו שוב."]]) {
      await field(page, "email").fill(typed);
      await send(page).click();
      await expect(refusal(page), typed).toHaveText(text);
    }
    await field(page, "email").fill("050-123-4567");
    await send(page).click();
    await expect(refusal(page)).toHaveText("לחשבון שנפתח עם מספר טלפון אין קישור באימייל. התקשרו אלינו ונאפס לכם את הסיסמה: 050-852-4448");
    const call = refusal(page).getByRole("link");
    await expect(call).toHaveAttribute("href", "tel:0508524448");
    expect(await call.evaluate((a) => a.getClientRects().length), "in one piece").toBe(1);
    await expect.poll(() => seen(refusal(page)), "all of it, down to the number").toBe(true);
    expect(bodies(w, "recover")).toEqual([]);
    // Our mail service does not send: nothing is wrong with his address.
    w.answers.recover = { status: 400, json: { code: 400, error_code: "email_address_not_authorized", msg: 'Email address "dana@example.com" cannot be used as it is not authorized' } };
    await field(page, "email").fill(" Dana@Example.com\u200f");
    await send(page).click();
    await expect(refusal(page)).toHaveText("לא הצלחנו לשלוח את המייל. התקשרו אלינו ונעזור לכם להיכנס: 050-852-4448");
    expect(bodies(w, "recover")[0]).toMatchObject({ email: "dana@example.com" });
    w.answers.recover = { json: {} };
    await send(page).click();
    await expect(page.getByRole("button", { name: "→ חזרה להתחברות" })).toBeVisible();
    // The form was longer than this answer: on a small phone it stood behind the bar.
    for (const l of [page.getByRole("heading", { name: "איפוס סיסמה" }), page.getByText("נשלח אליה מייל")]) await expect.poll(() => seen(l)).toBe(true);
    await w.context.close();
  });

  test("another refusal in the place of the first one is brought into sight as well", async ({ browser, baseURL }) => {
    // The keyboard is open on a small phone.
    const w = await world(browser, baseURL, { screen: { ...SMALL, viewport: { width: 320, height: 330 } } }), { page } = w;
    await page.goto("forgot/");
    await field(page, "email").fill("dana");
    await send(page).click();
    await expect(refusal(page)).toHaveText("הקלידו כתובת אימייל מלאה או מספר טלפון מלא.");
    await field(page, "email").fill("dana@");
    // He presses while the place of the answer is behind the bar at the top.
    await send(page).evaluate((b) => { scrollBy(0, b.getBoundingClientRect().top - document.querySelector("header")!.getBoundingClientRect().bottom - 4); (b as HTMLElement).click(); });
    await expect(refusal(page)).toHaveText("כתובת האימייל אינה תקינה. בדקו אותה ונסו שוב.");
    await expect.poll(() => seen(refusal(page))).toBe(true);
    await w.context.close();
  });

  test("the link was opened without a line: it is not called an old one, and another try helps", async ({ browser, baseURL }) => {
    const w = await world(browser, baseURL), { page } = w;
    const part = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const token = `${part({ alg: "HS256", typ: "JWT" })}.${part({ sub: USER.id, exp: SESSION.expires_at, role: "authenticated" })}.sig`;
    const old = page.getByText("הקישור אינו תקף או שפג תוקפו. בקשו קישור חדש."), again = page.getByRole("button", { name: "נסו שוב" });
    w.answers.user = "no network";
    await page.goto(`reset/#access_token=${token}&refresh_token=r&expires_in=3600&token_type=bearer&type=recovery`);
    await expect(refusal(page)).toHaveText("שגיאת רשת. בדקו את החיבור ונסו שוב.");
    w.answers.user = { status: 418, text: "<html>Blocked</html>" };
    await again.click();
    await expect.poll(() => bodies(w, "user").length).toBe(2);
    await expect(refusal(page)).toHaveText("שגיאת רשת. בדקו את החיבור ונסו שוב.");
    await expect(old).toHaveCount(0);
    w.answers.user = { json: USER };
    await again.click();
    await expect(field(page, "password")).toBeVisible();
    await expect(refusal(page), "nothing is left of the first try").toHaveCount(0);
    // And an old one is an old one.
    w.answers.user = { status: 403, json: { code: 403, error_code: "bad_jwt", msg: "invalid JWT: unable to parse or verify signature, token is expired" } };
    await page.goto("about:blank");
    await page.goto(`reset/#access_token=${token}&refresh_token=r&expires_in=3600&token_type=bearer&type=recovery`);
    await expect(old).toBeVisible();
    await expect(again).toHaveCount(0);
    await w.context.close();
  });

  test("the new password: refused for what it is, and saved under his email", async ({ browser, baseURL }) => {
    const w = await world(browser, baseURL), { page } = w;
    await page.goto("reset/");
    await expect(page.getByRole("link", { name: "שליחת קישור חדש ←" })).toBeVisible();
    const part = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const token = `${part({ alg: "HS256", typ: "JWT" })}.${part({ sub: USER.id, exp: SESSION.expires_at, role: "authenticated" })}.sig`;
    const fromTheMail = async () => {
      w.answers.user = { json: USER };
      await page.goto("about:blank");
      await page.goto(`reset/#access_token=${token}&refresh_token=r&expires_in=3600&token_type=bearer&type=recovery`);
      await expect(field(page, "password")).toBeVisible();
    };
    await fromTheMail();
    expect(await page.locator('main form input[autocomplete="username"]').inputValue()).toBe(USER.email);
    for (const [msg, text] of [["New password should be different from the old password.", "זו הסיסמה הקודמת שלכם. בחרו סיסמה אחרת."], ["Password is known to be weak and easy to guess, please choose a different one.", "הסיסמה הזאת קלה מדי לניחוש. בחרו סיסמה אחרת."]]) {
      w.answers.user = { status: 422, json: { code: 422, msg } };
      for (const k of ["password", "again"]) await quietly(field(page, k), "toys2026");
      await send(page).click();
      await expect(refusal(page)).toHaveText(text);
      expect(bodies(w, "user").at(-1)).toMatchObject({ password: "toys2026" });
    }
    // The keyboard is open: the page stands at the button, and the answer comes far above it.
    await page.setViewportSize({ width: 393, height: 420 });
    w.answers.user = { json: USER };
    await send(page).click();
    for (const l of [page.getByRole("heading", { name: "בחירת סיסמה חדשה" }), page.getByText("הסיסמה עודכנה בהצלחה")]) await expect.poll(() => seen(l)).toBe(true);
    // The link ended while the page was open: he is given the way to a new one.
    await fromTheMail();
    for (const k of ["password", "again"]) await field(page, k).fill("toys2026");
    w.answers.user = { status: 403, json: { code: 403, error_code: "session_not_found", msg: "Session from session_id claim in JWT does not exist" } };
    await send(page).click();
    for (const l of [page.getByText("הקישור אינו תקף או שפג תוקפו. בקשו קישור חדש."), page.getByRole("link", { name: "שליחת קישור חדש ←" })]) await expect.poll(() => seen(l)).toBe(true);
    await w.context.close();
  });
});

test.describe("the screen that he asked for", () => {
  const signIn = async (page: Page) => {
    await expect(page).toHaveURL(/\/login\/(\?ended=1)?$/);
    await field(page, "email").fill("dana@example.com");
    await field(page, "password").fill("secret-1");
    await send(page).click();
  };

  test("signed out, he opens his orders or the link of a product: after signing in he is there; without a wish it is the catalogue", async ({ browser, baseURL }) => {
    for (const [wish, there] of [["account/", /\/account\/$/], ["product/?id=p3", /\/product\/\?id=p3$/], ["catalog/?cat=%D7%9B%D7%93%D7%95%D7%A8%D7%99%D7%9D", /\/catalog\/\?cat=/], ["login/", /\/catalog\/$/]] as const) {
      const w = await world(browser, baseURL), { page } = w;
      await page.goto(wish);
      await signIn(page);
      await expect(page, wish).toHaveURL(there);
      await page.waitForTimeout(400);
      await expect(page, `${wish}: and stays there`).toHaveURL(there);
      expect(w.errors).toEqual([]);
      await w.context.close();
    }
  });

  test("whoever pressed \"התנתקות\" leaves nothing: the next one on this device comes to the catalogue", async ({ browser, baseURL }) => {
    const w = await world(browser, baseURL), { page } = w;
    await page.goto("account/");
    await signIn(page);
    await expect(page).toHaveURL(/\/account\/$/);
    await page.getByRole("button", { name: "תפריט" }).tap();
    await page.getByRole("button", { name: "התנתקות" }).tap();
    await expect(page.locator("main").getByRole("link", { name: "התחברות" })).toBeVisible();
    await page.locator("main").getByRole("link", { name: "התחברות" }).tap();
    await signIn(page);
    await expect(page).toHaveURL(/\/catalog\/$/);
    expect(w.errors).toEqual([]);
    await w.context.close();
  });

  test("signed out in one tab while another one stood on a screen: only the same person comes back to it", async ({ browser, baseURL }) => {
    for (const [uid, there] of [[SESSION.user.id, /\/account\/$/], ["00000000-0000-4000-8000-00000000000b", /\/catalog\/$/]] as const) {
      const w = await world(browser, baseURL), { page } = w;
      await page.goto("login/");
      await signIn(page);
      await expect(page).toHaveURL(/\/catalog\/$/);
      const second = await w.context.newPage();
      await second.goto("account/");
      await expect(second.locator("main h1")).toBeVisible();
      await page.bringToFront();
      await page.getByRole("button", { name: "תפריט" }).tap();
      await page.getByRole("button", { name: "התנתקות" }).tap();
      await second.bringToFront();
      w.answers.token = { json: { ...SESSION, user: { ...SESSION.user, id: uid } } };
      await second.waitForTimeout(2_100); // for two seconds a session of whoever just signed out is taken for a late token (lib/identity.ts)
      await signIn(second);
      await expect(second, uid).toHaveURL(there);
      expect(w.errors).toEqual([]);
      await w.context.close();
    }
  });

  test("he went on from the sign-in by himself, and signs in later: the catalogue, not the screen from before", async ({ browser, baseURL }) => {
    const w = await world(browser, baseURL), { page } = w;
    await page.goto("account/");
    await expect(page).toHaveURL(/\/login\/$/);
    await page.goto("accessibility/");
    await expect(page.locator("main h1")).toBeVisible();
    await page.goto("login/");
    await signIn(page);
    await expect(page).toHaveURL(/\/catalog\/$/);
    await w.context.close();
  });

  test("somebody who may not see a management screen is not caught between two pages", async ({ browser, baseURL }) => {
    const w = await world(browser, baseURL), { page } = w;
    await page.goto("admin/prices/");
    await signIn(page);
    await expect(page).toHaveURL(/\/catalog\/$/);
    await page.waitForTimeout(600);
    await expect(page).toHaveURL(/\/catalog\/$/);
    expect(w.errors).toEqual([]);
    await w.context.close();
  });
});
