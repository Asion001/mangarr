import { expect, test, type Page } from "@playwright/test";

async function mockDiscover(page: Page) {
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/auth/status")) {
      await route.fulfill({ json: { authenticated: true, account: { kind: "local", id: 7, username: "reader", permissions: ["requests.create"] } } });
      return;
    }
    if (path.endsWith("/discover")) {
      await route.fulfill({
        json: {
          generatedAt: "2026-09-19T12:00:00Z",
          popularCached: false,
          recommendations: [{ seriesId: 1, title: "Recommended One", language: "en", status: "ongoing", books: 10, unread: 4, changedAt: "2026-09-19T11:00:00Z", coverUrl: "", genres: ["Drama"], matchingGenres: ["Drama"], reason: "matches-genres" }],
          updates: [{ seriesId: 2, title: "Updated One", language: "uk", status: "ongoing", books: 8, unread: 1, changedAt: "2026-09-19T10:00:00Z", coverUrl: "", genres: [], latestChapter: "8", reason: "recent-update" }],
          popular: [{ moduleId: 4, moduleName: "source", sourceId: "catalog", sourceName: "Catalog", title: "Popular One", language: "ru", url: "/popular-one", previewToken: "tok-one" }],
          sourceErrors: [{ source: "slow", name: "Slow source", error: "timed out" }],
        },
      });
      return;
    }
    if (path.endsWith("/reading/shelf")) {
      await route.fulfill({ json: { user: "reader", items: [] } });
      return;
    }
    if (path.endsWith("/tags")) {
      await route.fulfill({ json: [] });
      return;
    }
    await route.fulfill({ json: {} });
  });
}

test("reader Discover page combines recommendations, updates and source titles", async ({ page }) => {
  await mockDiscover(page);
  await page.goto("/discover");

  await expect(page.getByRole("heading", { name: "Discover", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Discover", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Recommendations" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Open series: Recommended One" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Recently updated" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Popular from your sources" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Preview: Popular One" })).toBeVisible();
  await page.getByRole("button", { name: "1 source didn’t answer" }).click();
  await expect(page.getByRole("dialog", { name: "1 source didn’t answer" })).toContainText("Slow sourcetimed out");
  await page.keyboard.press("Escape");
  for (const shelf of ["recommendations", "recently-updated", "popular"]) {
    await expect(page.locator(`a[href="/discover/${shelf}"]`)).toHaveText("See all");
  }
});

/** toEnd scrolls to the end of what is loaded. */
const toEnd = (page: Page) => page.getByText("Loading more…").scrollIntoViewIfNeeded();
const filters = (page: Page) => page.getByRole("button", { name: "Filters", exact: true });
const search = (page: Page) => page.getByRole("combobox", { name: "Search" });

function libraryItem(id: number, title = `Lantern Journey ${id}`) {
  return { seriesId: id, title, language: "en", status: "ongoing", books: 12, unread: 3, changedAt: "2026-09-19T11:00:00Z", coverUrl: "", genres: ["Adventure"], matchingGenres: ["Adventure"], reason: "matches-genres" };
}

function sourceItem(id: number, existingSeriesId = 0) {
  return { moduleId: 4, moduleName: "source", sourceId: "catalog", sourceName: "Cloud Catalog", title: `Cloudbound Ledger ${id}`, language: "en", url: `/cloud-${id}`, existingSeriesId, previewToken: `tok-${id}` };
}

test("shelves follow empty continuation pages and stop at the end", async ({ page }) => {
  await mockDiscover(page);
  const cursors: (string | null)[] = [];
  await page.route("**/api/v1/discover/popular?**", async (route) => {
    const cursor = new URL(route.request().url()).searchParams.get("cursor");
    cursors.push(cursor);
    await route.fulfill({ json: { library: [], popular: cursor === null ? Array.from({ length: 36 }, (_, i) => sourceItem(i)) : cursor === "empty" ? [] : [sourceItem(99)], sourceErrors: [], nextCursor: cursor === null ? "empty" : cursor === "empty" ? "last" : undefined } });
  });
  await page.goto("/discover/popular");
  await expect(page.getByRole("button", { name: "Preview: Cloudbound Ledger 0", exact: true })).toBeVisible();
  await toEnd(page);
  await expect(page.getByRole("status").filter({ hasText: /^37 titles$/ })).toBeVisible();
  // StrictMode can cancel and replay the first request; continuation requests must not repeat.
  expect(cursors.filter(Boolean)).toEqual(["empty", "last"]);
  await expect(page.getByRole("button", { name: "Preview: Cloudbound Ledger 99", exact: true })).toBeVisible();
});

test("filters, sort and view are the shared ones and come back on the next visit", async ({ page }) => {
  await mockDiscover(page);
  const queries: URLSearchParams[] = [];
  await page.route("**/api/v1/discover/recommendations?**", async (route) => {
    queries.push(new URL(route.request().url()).searchParams);
    await route.fulfill({ json: { library: [{ ...libraryItem(1), score: 8.1, format: "manga", year: 2019 }], popular: [], sourceErrors: [], total: 1, options: { languages: ["en", "uk"], genres: ["Adventure", "Drama"], sources: [], libraries: [], tags: [] } } });
  });
  await page.goto("/discover/recommendations");
  await expect(page.getByRole("link", { name: "Open series: Lantern Journey 1" })).toContainText("8.1");
  await filters(page).click();
  const panel = page.getByRole("complementary", { name: "Filters" });
  await panel.getByRole("button", { name: /^Status/ }).click();
  await panel.getByRole("button", { name: "Completed", exact: true }).click();
  await expect(search(page)).toHaveValue("status=completed");
  await expect.poll(() => queries.at(-1)!.get("q")).toBe("status=completed");
  // the only library and source are no choice
  await expect(panel.getByRole("button", { name: /^Source/ })).toHaveCount(0);

  await page.getByRole("button", { name: "Sort: Recommended" }).click();
  const by = page.getByRole("dialog", { name: "Sort by" }).getByRole("group", { name: "Sort by" });
  await by.getByRole("button", { name: "Title" }).click();
  await expect.poll(() => queries.at(-1)!.get("sort")).toBe("title");
  await by.getByRole("button", { name: "Title" }).click();
  await expect.poll(() => queries.at(-1)!.get("order")).toBe("desc");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Sort: Title, Descending" })).toBeVisible();

  await page.getByRole("button", { name: "View", exact: true }).click();
  await page.getByRole("dialog", { name: "View" }).getByText("Table", { exact: true }).click();
  await page.keyboard.press("Escape");
  const table = page.getByRole("table");
  await expect(table.getByRole("link", { name: "Lantern Journey 1" })).toHaveAttribute("href", "/series/1");
  await expect(table).toContainText("Based on your Adventure reading");

  await search(page).fill("status=completed lantern");
  await expect.poll(() => queries.at(-1)!.get("q")).toBe("status=completed lantern");
  await page.getByRole("link", { name: "Back to Discover" }).click();
  await page.locator('a[href="/discover/recommendations"]').click();
  // the filters stay, the words don't
  await expect(search(page)).toHaveValue("status=completed");
  await expect(page.getByRole("button", { name: "Sort: Title, Descending" })).toBeVisible();
  await expect(page.getByRole("table")).toBeVisible();
  expect(queries.every((params) => !params.has("cursor"))).toBe(true);
  // an address with its own search doesn't get the remembered filters
  await page.goto("/discover/recommendations?q=genre%3DDrama");
  await expect(search(page)).toHaveValue("genre=Drama");
});

test("popular on a phone: older links, only its own filters, and rows that open", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockDiscover(page);
  let last = new URLSearchParams();
  await page.route("**/api/v1/discover/popular?**", async (route) => {
    last = new URL(route.request().url()).searchParams;
    expect(last.get("sort")).toBe("popularity");
    await route.fulfill({ json: { library: [], popular: [sourceItem(1), sourceItem(2, 9), sourceItem(3), sourceItem(4)], sourceErrors: [], options: { languages: ["en", "uk"], genres: [], sources: ["Cloud Catalog", "Other"], libraries: [], tags: [] } } });
  });
  await page.goto("/discover/popular?genre=Adventure&format=manga&lang=en&inLibrary=false&sort=title");
  await expect(search(page)).toHaveValue("language=en added=no");
  await expect.poll(() => last.get("q")).toBe("language=en added=no");
  await expect(page.getByRole("link", { name: "Open series: Cloudbound Ledger 2" })).toHaveAttribute("href", "/series/9");
  await page.screenshot({ path: testInfo.outputPath("discover-popular-phone-grid.png") });
  await filters(page).click();
  const sheet = page.getByRole("dialog", { name: "Sort and filter" });
  await expect(sheet.getByRole("button", { name: /^Genre/ })).toHaveCount(0);
  await sheet.getByRole("button", { name: /^Sort by/ }).click();
  for (const name of ["Popularity", "Recently updated"]) await expect(sheet.getByRole("button", { name, exact: true })).toBeVisible();
  await expect(sheet.getByRole("button", { name: "Title", exact: true })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("discover-popular-phone-filters.png") });
  await sheet.getByRole("button", { name: "Show 4 titles" }).click();
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("button", { name: "Show as a table" }).click();
  const list = page.locator("main");
  await expect(list.getByRole("link", { name: /Cloudbound Ledger 2/ })).toHaveAttribute("href", "/series/9");
  await page.route("**/api/v1/previews", (route) => route.fulfill({ json: { seriesId: 55, created: true, inLibrary: false } }));
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await list.getByRole("button", { name: /Cloudbound Ledger 3/ }).click();
  await expect(page).toHaveURL(/\/series\/55$/);
});

test("words look through the popular titles loaded so far", async ({ page }) => {
  await mockDiscover(page);
  const asked: URLSearchParams[] = [];
  await page.route("**/api/v1/discover/popular?**", async (route) => {
    const params = new URL(route.request().url()).searchParams;
    asked.push(params);
    const from = Number(params.get("cursor") ?? 0);
    await route.fulfill({ json: { library: [], popular: Array.from({ length: 36 }, (_, i) => sourceItem(from + i)), sourceErrors: [], nextCursor: String(from + 36) } });
  });
  await page.goto("/discover/popular");
  await expect(page.getByRole("button", { name: "Preview: Cloudbound Ledger 0", exact: true })).toBeVisible();
  await search(page).fill("ledger 40");
  await expect(page.getByText("No matching titles", { exact: true })).toBeVisible();
  await expect(page.getByText("Only the 36 titles loaded so far are searched.")).toBeVisible();
  await page.waitForTimeout(500);
  expect(asked.some((params) => params.has("cursor") || params.has("q"))).toBe(false);
  await page.getByRole("button", { name: "Load more", exact: true }).click();
  await expect(page.getByRole("button", { name: "Preview: Cloudbound Ledger 40", exact: true })).toBeVisible();
  await expect(page.getByText("1 title so far").first()).toBeVisible();
});

test("an expired cursor keeps cards visible and restarts without the cursor", async ({ page }) => {
  await mockDiscover(page);
  let firstPages = 0;
  let continuations = 0;
  await page.route("**/api/v1/discover/recently-updated?**", async (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (params.has("cursor")) {
      continuations++;
      await route.fulfill({ status: 410, json: { detail: "Cursor expired" } });
    } else {
      firstPages++;
      await route.fulfill({ json: { library: [libraryItem(continuations ? 2 : 1)], popular: [], sourceErrors: [], nextCursor: continuations ? undefined : "expired" } });
    }
  });
  await page.goto("/discover/recently-updated");
  await expect(page.getByRole("button", { name: "Restart browsing" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Open series: Lantern Journey 1" })).toBeVisible();
  await page.getByRole("button", { name: "Restart browsing" }).click();
  await expect(page.getByRole("link", { name: "Open series: Lantern Journey 2" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Open series: Lantern Journey 1" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Restart browsing" })).toHaveCount(0);
  expect(firstPages).toBeGreaterThanOrEqual(2);
  expect(continuations).toBe(1);
});

test("initial and continuation failures retry, and source warnings preserve results", async ({ page }) => {
  await mockDiscover(page);
  let failInitial = true;
  let failContinuation = true;
  const cursors: (string | null)[] = [];
  await page.route("**/api/v1/discover/popular?**", async (route) => {
    const cursor = new URL(route.request().url()).searchParams.get("cursor");
    cursors.push(cursor);
    if ((!cursor && failInitial) || (cursor && failContinuation)) {
      await route.fulfill({ status: 503, json: { detail: "Temporarily unavailable" } });
      return;
    }
    const continuation = new URL(route.request().url()).searchParams.has("cursor");
    await route.fulfill({ json: { library: [], popular: [sourceItem(continuation ? 2 : 1)], sourceErrors: continuation ? [] : [{ source: "4:quiet", name: "Quiet Catalog", error: "Timed out" }], nextCursor: continuation ? undefined : "next" } });
  });
  await page.goto("/discover/popular");
  await expect(page.getByText("Temporarily unavailable")).toBeVisible();
  failInitial = false;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("button", { name: "Preview: Cloudbound Ledger 1" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  failContinuation = false;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("status").filter({ hasText: /^2 titles$/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "1 source didn’t answer" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Preview: Cloudbound Ledger 2" })).toBeVisible();
  expect(cursors.filter(Boolean)).toEqual(["next", "next"]);
});

test("manager shelf cards open previews and library cards use the shared design", async ({ page }, testInfo) => {
  await mockDiscover(page);
  await page.addInitScript(() => localStorage.setItem("mangarr:ui:local:7", JSON.stringify({ mode: "editing", locale: "en" })));
  await page.route("**/api/v1/auth/status", (route) => route.fulfill({ json: { authenticated: true, account: { kind: "local", id: 7, username: "manager", permissions: ["library.manage"] } } }));
  await page.route("**/api/v1/catalogs", (route) => route.fulfill({ json: { items: [], errors: [], generation: 1 } }));
  await page.route("**/api/v1/rootfolders", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/v1/tags", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/v1/discover/popular?**", (route) => route.fulfill({ json: { library: [], popular: [sourceItem(1)], sourceErrors: [] } }));
  await page.goto("/discover/popular");
  await expect(page.getByRole("button", { name: "Preview: Cloudbound Ledger 1" })).toBeVisible();
  await page.route("**/api/v1/discover/recommendations?**", (route) => route.fulfill({ json: { library: Array.from({ length: 12 }, (_, i) => libraryItem(i + 1)), popular: [], sourceErrors: [] } }));
  await page.goto("/discover/recommendations?genre=Adventure&sort=recommended");
  await expect(page.getByRole("link", { name: "Open series: Lantern Journey 1", exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("discover-recommendations-desktop.png") });
});

test("changing filters after paging replaces the grid and starts without a cursor", async ({ page }) => {
  await mockDiscover(page);
  const requests: URLSearchParams[] = [];
  await page.route("**/api/v1/discover/recommendations?**", async (route) => {
    const params = new URL(route.request().url()).searchParams;
    requests.push(params);
    const filtered = params.get("q") === "status=completed";
    const next = params.has("cursor");
    await route.fulfill({ json: { library: [libraryItem(filtered ? 3 : next ? 2 : 1)], popular: [], sourceErrors: [], nextCursor: !filtered && !next ? "next" : undefined } });
  });
  await page.goto("/discover/recommendations");
  await expect(page.getByRole("link", { name: "Open series: Lantern Journey 2" })).toBeVisible();
  await search(page).fill("status=completed");
  await expect(page.getByRole("link", { name: "Open series: Lantern Journey 3" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Open series: Lantern Journey 1" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Open series: Lantern Journey 2" })).toHaveCount(0);
  expect(requests.filter((params) => params.has("q")).every((params) => !params.has("cursor"))).toBe(true);
});

test("empty library shelves can clear filters on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockDiscover(page);
  await page.route("**/api/v1/discover/recently-updated?**", async (route) => {
    const empty = new URL(route.request().url()).searchParams.get("q") === "status=completed";
    await route.fulfill({ json: { library: empty ? [] : [libraryItem(1)], popular: [], sourceErrors: [] } });
  });
  await page.goto("/discover/recently-updated?status=completed");
  await expect(page.getByText("No matching titles", { exact: true })).toBeVisible();
  expect(await page.locator("main").evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(page.getByRole("link", { name: "Open series: Lantern Journey 1" })).toBeVisible();
  await expect(page).not.toHaveURL(/status/);
});

test("a phone's browser tab loads more of a shelf only when you scroll to its end", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockDiscover(page);
  const cursors: (string | null)[] = [];
  await page.route("**/api/v1/discover/popular?**", async (route) => {
    const cursor = new URL(route.request().url()).searchParams.get("cursor");
    cursors.push(cursor);
    const from = Number(cursor ?? 0);
    await route.fulfill({ json: { library: [], popular: Array.from({ length: 36 }, (_, i) => sourceItem(from + i)), sourceErrors: [], nextCursor: String(from + 36) } });
  });
  await page.goto("/discover/popular");
  await expect(page.getByRole("button", { name: "Preview: Cloudbound Ledger 0", exact: true })).toBeVisible();
  // the page scrolls here, not main: the old observer took main as its root and fetched every page
  await page.waitForTimeout(1000);
  expect(cursors.filter(Boolean)).toEqual([]);
  await toEnd(page);
  await expect(page.getByRole("button", { name: "Preview: Cloudbound Ledger 36", exact: true })).toBeAttached();
  await page.waitForTimeout(500);
  expect(cursors.filter(Boolean)).toEqual(["36"]);
});

test("Discover rows scroll out to the screen's edges and start in line with the page", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockDiscover(page);
  await page.goto("/discover");
  const card = page.getByRole("link", { name: "Open series: Recommended One" });
  await expect(card).toBeVisible();
  const row = card.locator("xpath=..");
  const heading = page.getByRole("heading", { name: "Recommendations" });
  const [rowBox, cardBox, headingBox] = await Promise.all([row.boundingBox(), card.boundingBox(), heading.boundingBox()]);
  expect(rowBox!.x).toBe(0);
  expect(rowBox!.width).toBe(390);
  expect(cardBox!.x).toBe(headingBox!.x);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("popular cards get their score and facts when found, and open as previews", async ({ page }) => {
  await mockDiscover(page);
  await page.route("**/api/v1/discover/popular?**", (route) => route.fulfill({ json: { library: [], sourceErrors: [], popular: [
    { ...sourceItem(1), info: { format: "manhwa", year: 2018, status: "completed", genres: ["Action", "Fantasy", "Drama"], score: 8.7 } },
    { ...sourceItem(2), infoPending: true },
    { ...sourceItem(3), infoPending: true },
  ] } }));
  const asked: string[][] = [];
  await page.route("**/api/v1/discover/info", async (route) => {
    asked.push((route.request().postDataJSON() as { titles: string[] }).titles);
    await route.fulfill({ json: { items: { "Cloudbound Ledger 2": { format: "manga", year: 2021, status: "ongoing", genres: [], score: 7.4 } }, pending: [] } });
  });
  let opened: unknown;
  await page.route("**/api/v1/previews", async (route) => {
    opened = route.request().postDataJSON();
    await route.fulfill({ json: { seriesId: 55, created: true, inLibrary: false } });
  });
  await page.goto("/discover/popular");
  const first = page.getByRole("button", { name: "Preview: Cloudbound Ledger 1" });
  await expect(first).toContainText("8.7");
  await expect(first).toContainText("Manhwa · 2018 · Completed");
  await expect(first).toContainText("Action, Fantasy");
  await expect(first).not.toContainText("Drama");
  const second = page.getByRole("button", { name: "Preview: Cloudbound Ledger 2" });
  await expect(second).toContainText("7.4");
  await expect(second).toContainText("Manga · 2021 · Ongoing");
  expect(asked).toEqual([["Cloudbound Ledger 2", "Cloudbound Ledger 3"]]);
  await second.click();
  await expect(page).toHaveURL(/\/series\/55$/);
  expect(opened).toEqual({ discoverToken: "tok-2" });
});

for (const path of ["/discover", "/discover/recommendations"]) {
  test(`Back from a title returns to the same place on ${path}`, async ({ page }) => {
    await mockDiscover(page);
    const many = Array.from({ length: 36 }, (_, i) => libraryItem(i + 1));
    await page.route("**/api/v1/discover?**", (route) => route.fulfill({ json: { generatedAt: "2026-09-19T12:00:00Z", recommendations: many, updates: many, popular: [], sourceErrors: [] } }));
    await page.route("**/api/v1/discover/recommendations?**", (route) => route.fulfill({ json: { library: many, popular: [], sourceErrors: [] } }));
    await page.setViewportSize({ width: 1280, height: 500 });
    await page.goto(path);
    const main = page.locator("main");
    await expect(page.getByRole("link", { name: "Open series: Lantern Journey 1", exact: true }).first()).toBeVisible();
    await main.evaluate((el) => { el.scrollTop = 400; });
    const place = await main.evaluate((el) => el.scrollTop);
    expect(place).toBeGreaterThan(200);
    // the scroll event that notes the place comes with the next frame
    await page.waitForTimeout(100);
    await page.locator('main a[href="/series/1"]').first().evaluate((el: HTMLElement) => el.click());
    await expect(page).toHaveURL(/\/series\/1$/);
    await page.goBack();
    await expect.poll(() => main.evaluate((el) => el.scrollTop)).toBe(place);
  });
}
