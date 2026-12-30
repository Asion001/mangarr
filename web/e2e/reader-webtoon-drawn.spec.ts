import { expect, test } from "@playwright/test";

// Safari decodes big images late, so there the pages coming up are held drawn.
test.use({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15" });

test("on Safari the webtoon pages coming up are held drawn, and freed once far away", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 900 });
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (/\/read\/chapters\/1\/pages\/\d+$/.test(path)) {
      // a real bitmap: a worker can't draw SVG
      const body = await page.evaluate(() => {
        const c = document.createElement("canvas");
        c.width = 600;
        c.height = 2401;
        const g = c.getContext("2d")!;
        g.fillStyle = "#5a5";
        g.fillRect(0, 0, 600, 2401);
        return c.toDataURL("image/png").split(",")[1];
      });
      return route.fulfill({ contentType: "image/png", body: Buffer.from(body, "base64") }).catch(() => undefined);
    }
    if (path.endsWith("/auth/status")) return route.fulfill({ json: { authenticated: true, authDisabled: true, account: { kind: "anonymous", id: 0, permissions: [] } } });
    if (path.endsWith("/read/settings")) return route.fulfill({ json: { defaults: { mode: "webtoon", showTapZones: false }, series: null } });
    if (path.endsWith("/read/chapters/1") && route.request().method() === "GET") {
      return route.fulfill({ json: {
        id: 1, seriesId: 1, seriesTitle: "Strip", number: "1", readingDirection: "webtoon", downloaded: true, canDownload: false,
        pages: Array.from({ length: 12 }, (_, i) => ({ number: i + 1, mediaType: "image/png" })),
        progress: { page: 0, completed: false },
      } });
    }
    return route.fulfill({ json: [] });
  });

  await page.goto("/read/1");
  const canvases = (n: number) => page.locator(`[data-page="${n}"] canvas`);
  // a tall page is drawn in slices, which together cover all of it
  await expect(canvases(1)).toHaveCount(2);
  await expect(canvases(2)).toHaveCount(2);
  const covered = await page.locator('[data-page="1"]').evaluate((el) => {
    const c = [...el.querySelectorAll("canvas")].map((x) => x.getBoundingClientRect());
    const r = el.getBoundingClientRect();
    return Math.abs(c[0].top - r.top) < 1 && c[0].bottom > c[1].top && c[0].bottom - c[1].top < 5 && Math.abs(c[1].bottom - r.bottom) < 1 && Math.abs(c[0].width - r.width) < 1;
  });
  expect(covered).toBe(true);
  // Safari shows a line between pages that end between two pixels
  const heights = await page.locator("[data-page]").evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height));
  expect(heights.filter((h) => h % 1 !== 0)).toEqual([]);
  await expect(canvases(12)).toHaveCount(0);

  await page.locator('[data-page="8"]').evaluate((el) => el.scrollIntoView({ block: "start" }));
  await expect(canvases(8)).toHaveCount(2);
  await expect(canvases(1)).toHaveCount(0);
});
