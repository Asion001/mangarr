import { expect, test, type Page } from "@playwright/test";

const series = {
  id: 9, workId: 9, title: "Moonlit Garden", sortTitle: "moonlit garden", status: "completed", monitored: true, monitorNew: "none", preview: false,
  rootFolderId: 1, path: "Moonlit Garden", profileId: 1, language: "en", sourcePriorityMode: "inherit", readingDirection: "rtl",
  tags: [], metadata: {}, addOptions: { pending: false },
  addedAt: "2026-09-01T00:00:00Z", updatedAt: "2026-09-01T00:00:00Z", coverUrl: "", following: false, editions: [], sources: [], adaptations: [],
  stats: { chapterCount: 0, monitoredCount: 0, fileCount: 0, missingCount: 0, cleanedCount: 0, sizeOnDisk: 0, spaceSaved: 0, lastChapter: 0, readCount: 0, inProgressCount: 0 },
};

const item = (over: Record<string, unknown>) => ({ provider: "anilist", moduleId: 1, moduleName: "AniList", id: "0", title: "", ...over });

const recommendations = {
  related: [item({ id: "20", title: "Moonlit Garden: After Hours", relation: "sequel", format: "manga", year: 2021 })],
  similar: [
    item({ id: "30", title: "Lantern Street", votes: 120, existingSeriesId: 31, seriesCoverUrl: "api/v1/series/31/cover" }),
    item({ id: "40", title: "Paper Comet", votes: 80 }),
    item({ id: "50", title: "Quiet Harbor", votes: 40, request: { id: 5, status: "pending", mine: true } }),
    { ...item({ id: "", moduleId: 0, moduleName: "", title: "Rain Archive" }), existingSeriesId: 61, sharedGenres: ["Drama", "Fantasy"] },
  ],
  errors: [],
};

async function mock(page: Page) {
  await page.addInitScript(() => localStorage.setItem("mangarr:ui:user:3", JSON.stringify({ locale: "en", mode: "reading" })));
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/auth/status"))
      return route.fulfill({ json: { authenticated: true, account: { kind: "user", id: 3, username: "requester", permissions: ["requests.create"] } } });
    if (path.endsWith("/series/9")) return route.fulfill({ json: series });
    if (path.endsWith("/series/9/recommendations")) return route.fulfill({ json: recommendations });
    if (path.endsWith("/reading/shelf")) return route.fulfill({ json: { items: [] } });
    if (path.endsWith("/health")) return route.fulfill({ json: { checks: [] } });
    return route.fulfill({ json: [] });
  });
}

test("a title page recommends related and similar titles", async ({ page }) => {
  await mock(page);
  await page.goto("/series/9");
  const story = page.getByRole("region", { name: "Same story" });
  await expect(story).toContainText("Moonlit Garden: After Hours");
  await expect(story).toContainText("Sequel · manga · 2021");
  await expect(story.getByRole("button", { name: "Request", exact: true })).toBeVisible();

  const like = page.getByRole("region", { name: "More like this" });
  await expect(like.getByRole("link", { name: /Lantern Street/ })).toHaveAttribute("href", "/series/31");
  await expect(like).toContainText("Recommended on AniList");
  await expect(like).toContainText("Same genres: Drama, Fantasy");
  await expect(like.getByText("Requested")).toBeVisible();
  // Paper Comet is the only one left to ask for
  await expect(like.getByRole("button", { name: "Request", exact: true })).toHaveCount(1);

  await like.getByRole("button", { name: "In library 2" }).click();
  await expect(like).not.toContainText("Paper Comet");
  await expect(like).toContainText("Rain Archive");
  await like.getByRole("button", { name: "Not added 2" }).click();
  await expect(like).toContainText("Paper Comet");
  await expect(like).not.toContainText("Lantern Street");
});

test("on a phone the recommendations fit the screen", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mock(page);
  await page.goto("/series/9");
  await expect(page.getByRole("region", { name: "Same story" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

// related and similar titles open a page of their own, which looks for chapters
for (const found of [true, false]) {
  test(`a similar title opens at once, and ${found ? "turns into its preview" : "says when no source has it"}`, async ({ page }) => {
    await mock(page);
    let asked: Record<string, unknown> | undefined;
    let answer = () => {};
    const answered = new Promise<void>((resolve) => (answer = resolve));
    await page.route("**/api/v1/series/lookup/1/20", (route) =>
      route.fulfill({ json: item({ id: "20", title: "Moonlit Garden: After Hours", altTitles: ["Tsukiyo no Niwa"], description: "The garden opens again.", genres: ["Drama"] }) }));
    await page.route("**/api/v1/series/12", (route) => route.fulfill({ json: { ...series, id: 12, title: "Moonlit Garden: After Hours", preview: true } }));
    await page.route("**/api/v1/previews", async (route) => {
      asked = route.request().postDataJSON();
      await answered;
      return found ? route.fulfill({ json: { seriesId: 12, inLibrary: false, created: true } })
        : route.fulfill({ status: 404, contentType: "application/problem+json", json: { status: 404, detail: "none of the sources that answered has this title; no answer from", errors: [{ message: "Slow Shelf", location: "source" }] } });
    });
    let searches = 0;
    page.on("request", (r) => { if (r.url().endsWith("/api/v1/previews")) searches++; });
    await page.goto("/series/9");
    await page.getByRole("region", { name: "Same story" }).getByRole("link", { name: /After Hours/ }).click();
    await expect(page).toHaveURL(/\/title\/1\/20\?lang=en$/);
    await expect(page.getByRole("heading", { name: "Moonlit Garden: After Hours" })).toBeVisible();
    await expect(page.getByText("The garden opens again.")).toBeVisible();
    await expect(page.getByText("Looking for chapters in your sources…")).toBeVisible();
    expect(asked).toMatchObject({ metadata: { moduleId: 1, provider: "anilist", id: "20" }, titles: ["Tsukiyo no Niwa"], preferredLanguage: "en" });
    answer();
    if (found) {
      await expect(page).toHaveURL(/\/series\/12$/);
      await page.goBack();
      await expect(page).toHaveURL(/\/series\/9$/);
      return;
    }
    await expect(page.getByText("None of the sources that answered has this title.")).toBeVisible();
    await expect(page.getByText("No answer from: Slow Shelf")).toBeVisible();
    // coming back to the tab keeps the answer instead of searching again
    await page.evaluate(() => { window.dispatchEvent(new Event("visibilitychange")); document.dispatchEvent(new Event("visibilitychange")); });
    await page.waitForTimeout(300);
    expect(searches).toBe(1);
    await expect(page.getByText("The garden opens again.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Search again" })).toBeVisible();
    await page.getByRole("button", { name: "Request", exact: true }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    // on a phone, Back in the top bar returns to the title it came from
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("banner").getByRole("button", { name: "Back" }).click();
    await expect(page).toHaveURL(/\/series\/9$/);
  });
}
