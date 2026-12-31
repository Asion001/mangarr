import { expect, test } from "@playwright/test";

const tall = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="1800"><rect width="100%" height="100%" fill="#555"/></svg>`;

// Safari paints solid bars behind the clock and its address bar when something
// fixed touches the top or bottom of the screen, so no panel may.
test("an open reader panel stays off the screen's edges and takes the bars' place", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 700 });
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (/\/read\/chapters\/1\/pages\/\d+$/.test(path)) return route.fulfill({ contentType: "image/svg+xml", body: tall });
    if (path.endsWith("/auth/status")) return route.fulfill({ json: { authenticated: true, authDisabled: true, account: { kind: "anonymous", id: 0, permissions: [] } } });
    if (path.endsWith("/read/settings")) return route.fulfill({ json: { defaults: { mode: "webtoon", showTapZones: false }, series: null } });
    if (path.endsWith("/read/series/1/chapters")) return route.fulfill({ json: { items: [{ id: 1, number: "1", numberSort: 1, available: true, completed: false }], total: 1, page: 1 } });
    if (path.endsWith("/read/chapters/1") && route.request().method() === "GET") {
      return route.fulfill({ json: {
        id: 1, seriesId: 1, seriesTitle: "Strip", number: "1", readingDirection: "webtoon", downloaded: true, canDownload: false,
        pages: [1, 2, 3].map((number) => ({ number, mediaType: "image/svg+xml" })),
        progress: { page: 0, completed: false },
      } });
    }
    return route.fulfill({ json: [] });
  });
  await page.goto("/read/1");
  await expect(page.locator('[data-page="1"]')).toBeVisible();

  const panel = page.locator("[data-reader-panel]");
  const edges = () =>
    page.evaluate(() =>
      [...document.querySelectorAll("body *")]
        .filter((el) => getComputedStyle(el).position === "fixed" && getComputedStyle(el).display !== "none")
        .map((el) => el.getBoundingClientRect())
        .filter((r) => r.width > 0 && r.height > 0 && (r.top <= 0 || r.bottom >= innerHeight)).length,
    );
  for (const name of ["Reader settings", "Choose chapter", "Soundtrack"]) {
    if (!(await page.locator("[data-reader-bar]:visible").count())) await page.keyboard.press("m");
    await page.getByRole("button", { name, exact: true }).last().click();
    await expect(panel).toBeVisible();
    await expect(page.locator("[data-reader-bar]:visible")).toHaveCount(0);
    expect(await edges(), `${name} touches the edge of the screen`).toBe(0);
    // Escape closes the panel, not the reader
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(page).toHaveURL(/\/read\/1$/);
  }

  // a tap beside the chapter list closes it
  await page.keyboard.press("m");
  await page.getByRole("button", { name: "Choose chapter", exact: true }).last().click();
  await expect(panel).toBeVisible();
  await page.mouse.click(200, 20);
  await expect(panel).toHaveCount(0);
});
