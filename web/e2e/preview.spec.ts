import { expect, test } from "@playwright/test";

const preview = {
  id: 7, workId: 7, title: "Tower of Ash", sortTitle: "tower of ash", status: "ongoing", monitored: false, monitorNew: "none", preview: true,
  rootFolderId: 1, path: "Tower of Ash", profileId: 1, language: "en", sourcePriorityMode: "inherit", readingDirection: "rtl",
  tags: [], metadata: {
    description: "A courier climbs a burning tower.", genres: ["Action", "Drama"], format: "manhwa", year: 2020,
    ratings: { anilist: { score: 86, max: 100, votes: 1200 }, mangadex: { score: 9, max: 10, votes: 800 }, kitsu: { score: 10, max: 100, votes: 3 } },
  }, addOptions: { pending: false }, addedAt: "2026-09-01T00:00:00Z", updatedAt: "2026-09-01T00:00:00Z",
  coverUrl: "", following: false, editions: [], adaptations: [],
  sources: [{ id: 3, seriesId: 7, moduleId: 1, sourceId: "paper", sourceName: "MangaDex", lang: "en", mangaUrl: "/tower", title: "Tower of Ash", webUrl: "", priority: 0, enabled: true }],
  stats: { chapterCount: 2, monitoredCount: 0, fileCount: 0, missingCount: 0, cleanedCount: 0, sizeOnDisk: 0, spaceSaved: 0, lastChapter: 2, readCount: 0, inProgressCount: 0 },
};

test("search Read opens a preview, and Add to library adds it", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("mangarr:ui:anonymous:0", JSON.stringify({ locale: "en", mode: "editing" })));
  const posts: { path: string; body: unknown }[] = [];
  await page.route("**/api/v1/**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path.endsWith("/auth/status")) return route.fulfill({ json: { authenticated: true, authDisabled: true, account: { kind: "anonymous", id: 0, permissions: ["library.manage"] } } });
    if (path.endsWith("/series/lookup")) return route.fulfill({ json: { providers: 1, results: [{ moduleId: 2, provider: "anilist", id: "99", moduleName: "AniList", title: "Tower of Ash", altTitles: ["Ash Tower"], format: "manhwa" }] } });
    if (path.endsWith("/previews")) {
      posts.push({ path, body: req.postDataJSON() });
      return route.fulfill({ json: { seriesId: 7, created: true, inLibrary: false } });
    }
    if (path.endsWith("/series") && req.method() === "POST") {
      posts.push({ path, body: req.postDataJSON() });
      return route.fulfill({ json: { ...preview, preview: false, monitored: true } });
    }
    if (path.endsWith("/series/7/chapters")) return route.fulfill({ json: [
      { id: 71, seriesId: 7, number: "1", numberSort: 1, title: "The Courier", monitored: false, releaseDate: "2021-03-03T00:00:00Z", state: "missing", releases: [{ id: 1 }], readBy: [] },
      ...[2, 3, 4, 5].map((n) => ({ id: 70 + n, seriesId: 7, number: String(n), numberSort: n, title: "", monitored: false, releaseDate: "2021-03-03T00:00:00Z", state: "missing", releases: [{ id: n }], readBy: [] })),
    ] });
    if (path.endsWith("/series/7")) return route.fulfill({ json: preview });
    if (path.endsWith("/profiles")) return route.fulfill({ json: [{ id: 1, name: "Standard", isDefault: true, config: {} }] });
    if (path.endsWith("/queue")) return route.fulfill({ json: { total: 0, state: { paused: false }, items: [] } });
    if (path.endsWith("/reading/shelf")) return route.fulfill({ json: { items: [] } });
    if (path.endsWith("/health")) return route.fulfill({ json: { checks: [] } });
    return route.fulfill({ json: [] });
  });

  await page.goto("/add?q=tower");
  await page.getByTitle(/Read without adding/).click();
  await expect(page).toHaveURL(/\/series\/7$/);
  expect(posts[0].body).toEqual({ metadata: { moduleId: 2, provider: "anilist", id: "99" }, title: "Tower of Ash", titles: ["Ash Tower"] });

  await expect(page.getByText("Preview, not in your library")).toBeVisible();
  await expect(page.getByText("A courier climbs a burning tower.")).toBeVisible();
  const ratings = page.getByRole("region", { name: "Ratings" });
  await expect(ratings).toContainText("8.8"); // a score of 3 voters doesn't count
  await expect(ratings).toContainText("average of 2 sites");
  await expect(ratings).toContainText("MangaDex");
  const samples = page.getByRole("region", { name: "Try the first chapters" });
  await expect(samples).toContainText("Pages come straight from MangaDex.");
  await expect(samples.getByRole("listitem")).toHaveCount(3);
  await expect(samples.getByRole("link", { name: /The Courier/ })).toHaveAttribute("href", "/read/71");
  await samples.getByRole("button", { name: /Show all chapters/ }).click();
  await expect(samples.locator('a[href="/read/75"]:visible').first()).toBeVisible();
  await expect(page.getByRole("switch", { name: /Monitored/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Add to library…" }).click();
  await page.getByRole("button", { name: "Add without downloading" }).click();
  await expect.poll(() => posts.find((p) => p.path.endsWith("/series"))?.body).toMatchObject({
    title: "Tower of Ash", language: "en", monitor: "all", searchMissing: false,
    sources: [{ moduleId: 1, sourceId: "paper", url: "/tower", sourceName: "MangaDex", lang: "en", title: "Tower of Ash" }],
  });
});

test("someone who can only request asks for a preview", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/auth/status")) return route.fulfill({ json: { authenticated: true, account: { kind: "local", id: 7, username: "reader", permissions: ["requests.create"] } } });
    if (path.endsWith("/series/7/chapters")) return route.fulfill({ json: [] });
    if (path.endsWith("/series/7")) return route.fulfill({ json: preview });
    return route.fulfill({ json: {} });
  });
  await page.goto("/series/7");
  await expect(page.getByText("Getting the chapter list…")).toBeVisible();
  await expect(page.getByRole("button", { name: "Add to library…" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /2 sites/ })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole("button", { name: "Request", exact: true }).click();
  await expect(page).toHaveURL(/\/requests\?.*q=Tower/);
});
