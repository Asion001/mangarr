import { expect, test, type Page } from "@playwright/test";

const profile = {
  id: 1, name: "Default", isDefault: true, createdAt: "2026-09-24T00:00:00Z", updatedAt: "2026-09-24T00:00:00Z",
  config: {
    preferredScanlators: ["Team A"], blockedScanlators: [], allowUpgrades: false, minPages: 0,
    upscale: { enabled: false, upscalerId: 0, minWidth: 1400, maxWidth: 2048, model: "m", noise: 1, format: "source", quality: 90 },
    encode: { format: "keep", preset: "balanced", quality: 0, speed: 0, grayscale: true, progressive: false, minSavingsPct: 10, recycleOriginals: true },
    processTiming: "background", processExisting: false, cleanup: {},
  },
};
const general = { instanceName: "mangarr", publicUrl: "", imageCacheMaxMb: 0, backupRetention: 7, apiKey: "test" };

async function mock(page: Page, account: object = { kind: "anonymous", id: 0, permissions: ["admin"] }) {
  await page.addInitScript(() => {
    for (const who of ["anonymous:0", "user:1"]) localStorage.setItem(`mangarr:ui:${who}`, JSON.stringify({ locale: "en", mode: "editing" }));
  });
  await page.route("**/api/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/auth/status")) return route.fulfill({ json: { authenticated: true, authDisabled: true, account } });
    if (path.endsWith("/profiles")) return route.fulfill({ json: [profile] });
    if (path.endsWith("/settings/general")) return route.fulfill({ json: general });
    if (/\/series\/\d+$/.test(path)) return route.fulfill({ status: 404, json: { title: "Not Found", status: 404, detail: "series not found" } });
    if (path.endsWith("/upscalers/models")) return route.fulfill({ json: { models: [], sources: [] } });
    if (path.includes("/settings/")) return route.fulfill({ json: {} });
    return route.fulfill({ json: [] });
  });
}

test("a dialog takes the focus, asks before dropping changes, and gives the focus back", async ({ page }) => {
  await mock(page);
  await page.goto("/settings/profiles");
  const edit = page.getByRole("button", { name: "Edit" });
  const dialog = page.getByRole("dialog");
  const asked: string[] = [];
  let answer = false;
  page.on("dialog", (d) => { asked.push(d.message()); void (answer ? d.accept() : d.dismiss()); });

  await edit.click();
  await expect(dialog).toBeFocused();
  for (let i = 0; i < 40; i++) await page.keyboard.press("Tab");
  expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  await page.mouse.click(5, 400); // nothing changed: closes at once
  await expect(dialog).toBeHidden();
  await expect(edit).toBeFocused();
  expect(asked).toEqual([]);

  await edit.click();
  await dialog.getByLabel("Name").fill("Webtoons");
  await page.mouse.click(5, 400);
  await expect(dialog.getByLabel("Name")).toHaveValue("Webtoons");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  expect(asked).toEqual(Array(2).fill("Close without saving your changes?"));
  answer = true;
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("a field's label names its control and puts the cursor in it", async ({ page }) => {
  await mock(page);
  await page.goto("/settings/general");
  await page.getByText("Public URL", { exact: true }).click();
  const input = page.getByRole("textbox", { name: "Public URL" });
  await expect(input).toBeFocused();
  await expect(input).toHaveAccessibleDescription(/Used for links/);
});

test("on a phone the save bar stays above the tab bar", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 700 });
  await mock(page);
  await page.goto("/settings/general");
  await page.getByLabel("Instance name").fill("shelf");
  const bar = await page.getByRole("region", { name: "Unsaved changes" }).boundingBox();
  const tabs = await page.locator("nav").last().boundingBox();
  expect(bar!.y + bar!.height).toBeLessThanOrEqual(tabs!.y);
});

test("the server's settings send you to your account for the password", async ({ page }) => {
  await mock(page, { kind: "user", id: 1, username: "admin", permissions: ["admin"] });
  await page.goto("/settings/general");
  await expect(page.getByRole("link", { name: "Change password" })).toHaveAttribute("href", "/account/security");
  await expect(page.getByPlaceholder("New password")).toHaveCount(0);
});

test("a title that isn't there says so and leads back to the library", async ({ page }) => {
  await mock(page);
  await page.goto("/series/999");
  await expect(page.getByText("This title isn't in the library")).toBeVisible();
  await expect(page.getByRole("link", { name: "Open the library" })).toHaveAttribute("href", "/");
});
