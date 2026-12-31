import { expect, test, type Page } from "@playwright/test";

const tall = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="1800"><rect width="100%" height="100%" fill="#555"/></svg>`;

// Safari paints solid bars behind the clock and its address bar when something
// fixed touches the top or bottom of the screen, so no panel may.
async function open(page: Page, settings: Record<string, unknown> = {}) {
  await page.setViewportSize({ width: 390, height: 700 });
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (/\/read\/chapters\/\d+\/pages\/\d+$/.test(path)) return route.fulfill({ contentType: "image/svg+xml", body: tall });
    if (path.endsWith("/auth/status")) return route.fulfill({ json: { authenticated: true, authDisabled: true, account: { kind: "anonymous", id: 0, permissions: [] } } });
    if (path.endsWith("/read/settings")) return route.fulfill({ json: { defaults: { mode: "webtoon", showTapZones: false, ...settings }, series: null } });
    if (path.endsWith("/read/series/1/chapters")) return route.fulfill({ json: { items: [{ id: 1, number: "1", numberSort: 1, available: true, completed: false }], total: 1, page: 1 } });
    const chapter = path.match(/\/read\/chapters\/(\d+)$/);
    if (chapter && route.request().method() === "GET") {
      const id = Number(chapter[1]);
      return route.fulfill({ json: {
        id, seriesId: 1, seriesTitle: "Strip", number: String(id), readingDirection: "webtoon", downloaded: true, canDownload: false,
        pages: Array.from({ length: 12 }, (_, i) => i + 1).map((number) => ({ number, mediaType: "image/svg+xml" })),
        progress: { page: 0, completed: false },
        ...(id === 1 ? { prev: { id: 4, number: "4" }, next: { id: 6, number: "6" } } : {}),
      } });
    }
    return route.fulfill({ json: [] });
  });
  await page.goto("/read/1");
  await expect(page.locator('[data-page="1"]').first()).toBeVisible();
}

const bars = (page: Page) => page.locator("[data-reader-bar]:visible");
async function showBars(page: Page) {
  // they hide on their own a moment after opening
  await expect(bars(page)).toHaveCount(0);
  await page.keyboard.press("m");
  await expect(bars(page)).toHaveCount(2);
}
/** edges counts what is fixed to the top or bottom of the screen. */
const edges = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("body *")]
      .filter((el) => getComputedStyle(el).position === "fixed" && getComputedStyle(el).display !== "none")
      .map((el) => el.getBoundingClientRect())
      .filter((r) => r.width > 0 && r.height > 0 && (r.top <= 0 || r.bottom >= innerHeight)).length,
  );

test("an open reader panel stays off the screen's edges and takes the bars' place", async ({ page }) => {
  await open(page);
  const panel = page.locator("[data-reader-panel]");
  for (const name of ["Reader settings", "Choose chapter", "Soundtrack"]) {
    await showBars(page);
    await page.getByRole("button", { name, exact: true }).last().click();
    await expect(panel).toBeVisible();
    await expect(page.locator("[data-reader-bar]:visible")).toHaveCount(0);
    expect(await edges(page), `${name} touches the edge of the screen`).toBe(0);
    // Escape closes the panel, not the reader
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(page).toHaveURL(/\/read\/1$/);
  }

  // a tap beside the chapter list closes it
  await showBars(page);
  await page.getByRole("button", { name: "Choose chapter", exact: true }).last().click();
  await expect(panel).toBeVisible();
  await page.mouse.click(200, 20);
  await expect(panel).toHaveCount(0);
});

test("the reader's bars and tap zones float off the screen's edges", async ({ page }) => {
  await open(page, { showTapZones: true });
  await expect(page.getByTestId("tap-zones")).toBeVisible();
  expect(await edges(page), "the tap zones touch the edge of the screen").toBe(0);
  await showBars(page);
  expect(await edges(page), "the bars touch the edge of the screen").toBe(0);
  for (const button of await page.locator("[data-reader-bar] :is(a, button):visible").all()) {
    const box = (await button.boundingBox())!;
    expect(Math.min(box.width, box.height), await button.getAttribute("aria-label") ?? "").toBeGreaterThanOrEqual(43.9);
  }
  await expect(page.getByRole("button", { name: "Ch. 4, Previous chapter" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Ch. 6, Next chapter" })).toBeVisible();
});

test("the slider goes to a page of the long strip", async ({ page }) => {
  await open(page);
  await showBars(page);
  await page.getByRole("slider", { name: "Page" }).fill("9");
  const ninth = page.locator('[data-chapter="1"][data-page="9"]');
  await expect.poll(async () => Math.abs((await ninth.boundingBox())!.y)).toBeLessThan(2);
  await expect(page.locator("[data-reader-bar=bottom]")).toContainText("9 / 12");
  // still there once the pages around it have loaded
  await expect(ninth.locator("img").first()).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page.locator("[data-reader-bar=bottom]")).toContainText("9 / 12");
  await expect(ninth).toBeInViewport();
});

test("on a phone the settings open at half height, with the rest behind All settings", async ({ page }) => {
  await open(page);
  await showBars(page);
  await page.getByRole("button", { name: "Reader settings" }).click();
  const panel = page.getByRole("dialog", { name: "Reader settings" });
  expect((await panel.boundingBox())!.height).toBeLessThan(420);
  await expect(panel.getByRole("button", { name: /Taps and keys/ })).toBeHidden();
  await panel.getByRole("button", { name: "All settings" }).click();
  await panel.getByRole("button", { name: /Taps and keys/ }).click();
  await panel.getByRole("button", { name: "Edges" }).click();
  await expect(panel.getByRole("button", { name: "Edges" })).toHaveAttribute("aria-pressed", "true");
  expect(await edges(page)).toBe(0);
});

test("opening the soundtrack doesn't switch it on", async ({ page }) => {
  await open(page);
  await showBars(page);
  await page.getByRole("button", { name: "Soundtrack", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "Soundtrack" });
  await expect(sheet.getByRole("radio", { name: "Off" })).toBeChecked();
  await sheet.getByRole("button", { name: "Turn on" }).click();
  await expect(sheet.getByRole("radio", { name: "Off" })).not.toBeChecked();
});
