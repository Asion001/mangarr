import { expect, test, type Page } from "@playwright/test";

const series = {
  id: 1, workId: 1, title: "Long Series", sortTitle: "long series", status: "ongoing", monitored: true, monitorNew: "all",
  rootFolderId: 1, path: "Long Series", profileId: 1, language: "en", sourcePriorityMode: "inherit", readingDirection: "ltr",
  tags: [], metadata: {}, addOptions: { pending: false }, addedAt: "2026-09-01T00:00:00Z", updatedAt: "2026-09-01T00:00:00Z",
  coverUrl: "", following: false, sources: [], editions: [],
  stats: { chapterCount: 250, monitoredCount: 250, fileCount: 0, missingCount: 250, cleanedCount: 0, sizeOnDisk: 0, spaceSaved: 0, lastChapter: 250, readCount: 0, inProgressCount: 0 },
};

async function mockSeriesPage(page: Page, chapters: Record<string, unknown>[]) {
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/auth/status")) return route.fulfill({ json: { authenticated: true, authDisabled: true, account: { kind: "anonymous", id: 0, permissions: ["library.manage", "queue.manage"] } } });
    if (path.endsWith("/series/1/chapters")) return route.fulfill({ json: chapters });
    if (path.endsWith("/series/1")) return route.fulfill({ json: series });
    if (path.endsWith("/series")) return route.fulfill({ json: [series] });
    if (path.endsWith("/queue")) return route.fulfill({ json: { total: 0, state: { paused: false }, items: [] } });
    if (path.endsWith("/reading/shelf")) return route.fulfill({ json: { items: [] } });
    if (path.endsWith("/health")) return route.fulfill({ json: { checks: [] } });
    return route.fulfill({ json: [] });
  });
}

test("large chapter tables render one page while bulk selection still covers all", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("mangarr:ui:anonymous:0", JSON.stringify({ locale: "en", mode: "editing" })));
  const chapters = Array.from({ length: 250 }, (_, index) => ({
    id: index + 1, seriesId: 1, number: String(index + 1), numberSort: index + 1, title: `Chapter ${index + 1}`,
    monitored: true, releaseDate: "2026-09-01T00:00:00Z", state: "missing", releases: [], readBy: [],
  }));
  await mockSeriesPage(page, chapters);

  await page.goto("/series/1");
  const table = page.getByRole("table");
  await expect(page.getByText("Chapters (250)")).toBeVisible();
  await expect(table.locator("tbody > tr")).toHaveCount(50);
  await page.getByRole("combobox", { name: "Search" }).fill("chapter>0");
  await page.getByRole("button", { name: "Select all 250" }).click();
  await expect(page.getByText("250 selected")).toBeVisible();
  await expect(table.locator("tbody > tr")).toHaveCount(50);
});

test("a queued chapter's place in the queue and earlier chapters are in its menu", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("mangarr:ui:anonymous:0", JSON.stringify({ locale: "en", mode: "editing" })));
  const release = { id: 1, sourceName: "Reader source", name: "Release", uploadDate: "2026-09-01T00:00:00Z", removed: false, blocklisted: false };
  let markBody: unknown;
  await mockSeriesPage(page, [
    { id: 1, seriesId: 1, number: "1", numberSort: 1, title: "Queued chapter", monitored: true, releaseDate: "2026-09-01T00:00:00Z", state: "queued", releases: [release], readBy: [], job: { id: 9, status: "queued", priority: 3, progress: 0 } },
    { id: 2, seriesId: 1, number: "2", numberSort: 2, title: "Regular chapter", monitored: true, releaseDate: "2026-09-02T00:00:00Z", state: "missing", releases: [{ ...release, id: 2 }], readBy: [] },
  ]);
  await page.route("**/api/v1/read/chapters/1/mark", async (route) => {
    markBody = route.request().postDataJSON();
    await route.fulfill({ json: {} });
  });

  await page.goto("/series/1");
  const queuedRow = page.getByRole("row").filter({ hasText: "Queued chapter" });
  await expect(page.getByRole("row").filter({ hasText: "Regular chapter" }).getByRole("button", { name: "Download" })).toBeVisible();
  await queuedRow.getByRole("button", { name: "More actions" }).click();
  await expect(page.getByRole("menuitem", { name: "Move to the top of the queue" })).toBeVisible();
  await page.getByRole("menuitem", { name: "Mark previous chapters read" }).click();
  await expect.poll(() => markBody).toEqual({ read: true, scope: "previous" });
});

for (const viewport of [{ width: 390, height: 844 }, { width: 768, height: 1024 }]) {
  test(`chapter actions fit without horizontal scrolling at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.addInitScript(() => {
      localStorage.setItem("mangarr:ui:anonymous:0", JSON.stringify({ locale: "en", mode: "editing" }));
      localStorage.setItem("mangarr:nav-collapsed", "true");
    });
    await mockSeriesPage(page, [{
      id: 1, seriesId: 1, number: "12.5", numberSort: 12.5, title: "A chapter title that must truncate instead of widening the page",
      monitored: true, releaseDate: "2026-09-01T00:00:00Z", state: "queued",
      releases: [{ id: 1, sourceName: "Reader source", name: "Chapter 12.5", uploadDate: "2026-09-01T00:00:00Z", removed: false, blocklisted: false }],
      readBy: [], job: { id: 9, status: "queued", priority: 3, progress: 0 },
    }]);

    await page.goto("/series/1");
    const row = page.locator('[data-row="1"]');
    await expect(row).toBeVisible();
    expect(await page.locator("main").evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    if (viewport.width < 768) await row.click();
    else await row.getByRole("button", { name: "More actions" }).click();
    await expect(page.getByRole(viewport.width < 768 ? "button" : "menuitem", { name: "Move to the top of the queue" })).toBeVisible();
  });
}
