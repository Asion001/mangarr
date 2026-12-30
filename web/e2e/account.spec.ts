import { test, expect, type Page } from "@playwright/test";

const ago = (hours: number) => new Date(Date.now() - hours * 36e5).toISOString();
const phone = { width: 390, height: 844 };

/** mock serves a signed-in reader's account pages; sent collects what the page writes. */
async function mock(page: Page, account: Record<string, unknown> = {}) {
  const sent: string[] = [];
  const saved: Record<string, unknown>[] = [];
  const answers: Record<string, unknown> = {
    "/me/ui-preferences": { locale: "en", mode: "reading", options: {}, updatedAt: ago(1) },
    "/me/languages": { perLibrary: false, languages: ["en"], libraries: [{ id: 1, name: "Manga", languages: [], available: [{ language: "en", titles: 9 }, { language: "ja", titles: 4 }] }] },
    "/me/sessions": [
      { id: "a", userId: 1, current: true, ip: "192.0.2.4", userAgent: "Mozilla/5.0 (X11; Linux x86_64) Chrome/140 Safari/537", createdAt: ago(200), lastSeenAt: ago(0), expiresAt: ago(-99) },
      { id: "b", userId: 1, ip: "2001:db8:1234:5678:9abc:def0:1234:5678", userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) CriOS/140 Safari/604", createdAt: ago(900), lastSeenAt: ago(30), expiresAt: ago(-99) },
    ],
    "/me/messenger": { telegram: { available: true }, discord: { available: false }, links: [{ id: 1, kind: "telegram", displayName: "@sample", status: "ok", events: [], mode: "instant", userId: 1, createdAt: ago(9), updatedAt: ago(9) }], mode: "instant", events: [], allowInstant: true, digestHour: 9 },
    "/reading/status": { enabled: true, listening: true, address: "127.0.0.1:25600", publicUrl: "" },
  };
  await page.route("**/api/v1/**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace(/^.*\/api\/v1/, "");
    if (path === "/auth/status") return route.fulfill({ json: { authenticated: true, account: { kind: "user", id: 1, username: "reader", group: "Users", permissions: ["apps"], ...account } } });
    if (req.method() !== "GET") {
      sent.push(`${req.method()} ${path}`);
      if (path === "/me/ui-preferences") {
        saved.push(req.postDataJSON());
        answers[path] = { ...req.postDataJSON(), updatedAt: ago(0) };
        return route.fulfill({ json: answers[path] });
      }
      return route.fulfill({ status: 204 });
    }
    return route.fulfill({ json: answers[path] ?? [] });
  });
  return { sent, saved };
}

test("signing out everywhere else asks first, and each browser is named", async ({ page }) => {
  const { sent } = await mock(page);
  await page.goto("/account/security");
  await expect(page.getByText("Chrome on iPhone")).toBeVisible();
  await page.getByRole("button", { name: "Sign out everywhere else" }).click();
  const ask = page.getByRole("dialog", { name: "Sign out everywhere else?" });
  await ask.getByRole("button", { name: "Cancel" }).click();
  expect(sent).toEqual([]);
  await page.getByRole("button", { name: "Sign out everywhere else" }).click();
  await ask.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect.poll(() => sent).toEqual(["POST /me/sessions/revoke-others"]);
  await expect(ask).toHaveCount(0);
});

test("an account that only signs in with single sign-on has no password to change", async ({ page }) => {
  await mock(page, { ssoOnly: true });
  await page.goto("/account/security");
  await expect(page.getByRole("heading", { name: "Where you're signed in" })).toBeVisible();
  await expect(page.getByLabel("Current password")).toHaveCount(0);
});

test("changing languages can be discarded, and leaving asks first", async ({ page }) => {
  const { sent } = await mock(page);
  await page.goto("/account/languages");
  const japanese = page.getByRole("checkbox", { name: "Japanese" });
  await japanese.check();
  page.once("dialog", (d) => void d.dismiss());
  await page.getByRole("link", { name: "Security" }).click();
  await expect(page).toHaveURL(/\/account\/languages$/);
  await page.getByRole("button", { name: "Discard" }).click();
  await expect(japanese).not.toBeChecked();
  await expect(page.getByRole("region", { name: "Unsaved changes" })).toHaveCount(0);
  expect(sent).toEqual([]);
});

test("unlinking a messenger asks first", async ({ page }) => {
  const { sent } = await mock(page);
  await page.goto("/account/notifications");
  await page.getByRole("button", { name: "Unlink" }).click();
  expect(sent).toEqual([]);
  await page.getByRole("dialog", { name: "Unlink Telegram?" }).getByRole("button", { name: "Unlink" }).click();
  await expect.poll(() => sent).toEqual(["DELETE /me/messenger/telegram"]);
});

test("dragging through colours saves only the one picked", async ({ page }) => {
  const { saved } = await mock(page);
  await page.goto("/account");
  const colour = page.getByLabel("Any colour");
  await colour.evaluate((el: HTMLInputElement) => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    for (const hex of ["#111111", "#222222", "#335577"]) {
      set.call(el, hex);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await expect.poll(() => saved.map((s) => (s.options as { accent: string }).accent)).toEqual(["#335577"]);
  await expect(colour).toHaveValue("#335577");
  await page.getByRole("button", { name: "Blue" }).click();
  await expect.poll(() => saved.length).toBe(2);
});

test("an administrator's permissions are one badge", async ({ page }) => {
  await mock(page, { group: "Admins", permissions: ["admin", "library.manage", "library.edit", "apps"] });
  await page.goto("/account");
  await expect(page.getByText("Everything", { exact: true })).toBeVisible();
  await expect(page.getByText("Edit titles")).toHaveCount(0);
});

test("on a phone the app tabs scroll inside their card and Add device is in sight", async ({ page }) => {
  await page.setViewportSize(phone);
  await mock(page);
  await page.goto("/account/apps");
  const last = page.getByRole("button", { name: /KOReader/ });
  await last.click();
  await expect(last).toHaveAttribute("aria-pressed", "true");
  const box = (await last.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(phone.width);
  expect(await page.locator("main").evaluate((m) => m.scrollWidth <= m.clientWidth)).toBe(true);
  await expect(page.getByRole("button", { name: "Add device" })).toBeVisible();
});
