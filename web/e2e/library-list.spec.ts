import { expect, test, type Page } from "@playwright/test";

const title = (id: number, over: Record<string, unknown> = {}) => ({
  id, title: `Title ${id}`, sortTitle: `title ${id}`, status: id % 3 ? "ongoing" : "completed", monitored: true, monitorNew: "all", rootFolderId: 1, path: `Title ${id}`, profileId: 1, language: "en",
  sourcePriorityMode: "inherit", readingDirection: "rtl", tags: [], metadata: {}, addOptions: { pending: false }, addedAt: "2026-09-17T00:00:00Z", updatedAt: "2026-09-17T00:00:00Z", coverUrl: "", following: false, score: 7.4,
  stats: { chapterCount: 20, monitoredCount: 20, fileCount: 12, missingCount: 8, cleanedCount: 0, sizeOnDisk: 1234, spaceSaved: 0, lastChapter: 20, readCount: 5, inProgressCount: 0, newCount: id === 2 ? 3 : 0 }, ...over,
});
const all = Array.from({ length: 130 }, (_, i) => title(i + 1));

/** mock is a small library server: it knows status= and words, groups by status, and pages. */
async function mock(page: Page, seen: URLSearchParams[], mode = "reading", permissions = ["library.manage", "library.edit", "library.add", "requests.manage"]) {
  await page.addInitScript((m) => localStorage.getItem("mangarr:ui:anonymous:0") ?? localStorage.setItem("mangarr:ui:anonymous:0", JSON.stringify({ locale: "en", mode: m })), mode);
  await page.route("**/api/v1/**", (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path.endsWith("/auth/status")) return route.fulfill({ json: { authenticated: true, authDisabled: true, account: { kind: "anonymous", id: 0, permissions } } });
    if (path.endsWith("/rootfolders")) return route.fulfill({ json: [{ id: 1, name: "English", path: "/manga/en", languages: ["en"] }, { id: 2, name: "My books", path: "/manga/uk", languages: ["uk"] }] });
    if (path.endsWith("/me/lists")) return route.fulfill({ json: { statuses: [{ status: "planned", count: 2 }], lists: [{ id: 7, name: "Space opera", kind: "custom", count: 3 }] } });
    if (path.endsWith("/reading/shelf")) return route.fulfill({ json: { items: [] } });
    if (path.endsWith("/health")) return route.fulfill({ json: { checks: [] } });
    if (path.endsWith("/series/search")) {
      const p = url.searchParams;
      seen.push(p);
      const status = p.get("q")?.match(/status=(\w+)/)?.[1];
      let items = all.filter((s) => !status || s.status === status);
      if (p.get("group") === "status") items = [...items.filter((s) => s.status === "ongoing"), ...items.filter((s) => s.status === "completed")];
      const n = Number(p.get("page") ?? 1);
      const size = Number(p.get("pageSize"));
      return route.fulfill({ json: { page: n, pageSize: size, total: items.length, totalSize: 99, languages: ["en", "uk"], genres: ["Action", "Slice of Life"], genreCounts: {}, requesters: [{ id: 5, name: "Alex" }], scoreFrom: "average", scoreProviders: [], hiddenByVotes: 0, items: items.slice((n - 1) * size, n * size) } });
    }
    return route.fulfill({ json: [] });
  });
}
const last = (seen: URLSearchParams[], name: string) => () => seen.at(-1)?.get(name) ?? "";
const search = (page: Page) => page.getByRole("combobox", { name: "Search" });
const phone = { width: 390, height: 844 };

test("the library is searched with words and typed filters, and keeps the filters", async ({ page }) => {
  const seen: URLSearchParams[] = [];
  await mock(page, seen);
  await page.goto("/");
  await search(page).fill("title status=completed");
  await expect.poll(last(seen, "q")).toBe("status=completed title");
  await expect(page.getByText("43 titles").first()).toBeVisible();
  // by hand it is the same text
  await page.getByRole("button", { name: "Filters" }).click();
  const panel = page.getByRole("complementary", { name: "Filters" });
  await panel.getByRole("button", { name: /^Genres and tags/ }).click();
  await panel.getByRole("radio", { name: "All of these" }).click();
  // two picks faster than the address follows
  await panel.evaluate(async (el) => {
    for (const name of ["Action", "Slice of Life"]) {
      [...el.querySelectorAll("button")].find((b) => b.textContent === name)!.click();
      await new Promise((next) => setTimeout(next));
    }
  });
  await expect(search(page)).toHaveValue('title status=completed genre=Action;"Slice of Life"');
  // a list goes to the server by its id
  await panel.getByRole("button", { name: /^List/ }).click();
  await panel.getByRole("button", { name: "Space opera" }).click();
  await expect.poll(last(seen, "q")).toContain("list=7");
  // the next visit starts with the filters, not with the words, and the panel is still open
  await page.goto("/");
  await expect(search(page)).toHaveValue('status=completed genre=Action;"Slice of Life" list="Space opera"');
  await expect(panel).toBeVisible();
  await page.getByRole("button", { name: "Clear", exact: true }).click();
  await expect.poll(last(seen, "q")).toBe("");
  await page.goto("/");
  await expect(search(page)).toHaveValue("");
});

test("links and choices from before open as typed filters", async ({ page }) => {
  const seen: URLSearchParams[] = [];
  await mock(page, seen);
  await page.goto("/?filter=missing&genre=Action,Drama&genreMatch=any&root=2&requestedBy=5&sort=size");
  // people and libraries get their names once those are loaded, so the order can differ
  await expect.poll(async () => (await search(page).inputValue()).match(/\w+=(?:"[^"]*"|\S)+/g)?.sort()).toEqual(["by=Alex", "downloads=missing", "genre=Action,Drama", 'library="My books"']);
  await expect.poll(last(seen, "sort")).toBe("size");
  await expect.poll(last(seen, "order")).toBe("desc");
  await page.goto("/?list=7");
  await expect(search(page)).toHaveValue('list="Space opera"');
  await page.evaluate(() => { localStorage.removeItem("mangarr:library:filters"); localStorage.setItem("mangarr:library:reading", "unread"); });
  await page.goto("/");
  await expect(search(page)).toHaveValue("reading=unread");
});

test("covers stand under headings when grouped, and come in pages or as you scroll", async ({ page }) => {
  const seen: URLSearchParams[] = [];
  await mock(page, seen);
  await page.goto("/");
  await expect(page.getByText("1 to 48 of 130 titles")).toBeVisible();
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByText("Title 49", { exact: true })).toBeVisible();
  await expect(page).toHaveURL(/page=2/);
  // Back from a title returns to the same page
  await page.getByRole("link", { name: /Title 60/ }).click();
  await expect(page).toHaveURL(/series\/60/);
  await page.goBack();
  await expect(page.getByText("Page 2 of 3")).toBeVisible();

  await page.getByRole("button", { name: "View", exact: true }).click();
  const view = page.getByRole("dialog", { name: "View" });
  await view.getByRole("checkbox", { name: "Status" }).check();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("heading", { name: "Ongoing" })).toBeVisible();
  await expect(page.getByText("Page 1 of 3")).toBeVisible();

  await page.getByRole("button", { name: "View", exact: true }).click();
  await view.getByRole("switch", { name: "Infinite scroll" }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Next" })).toHaveCount(0);
  await expect(async () => {
    await page.locator("main").evaluate((m) => m.scrollTo(0, m.scrollHeight));
    await expect(page.getByText("Title 129", { exact: true })).toBeInViewport({ timeout: 300 });
  }).toPass();
  await expect(page.getByRole("heading", { name: "Completed" })).toHaveCount(1);
  // and Back returns to the same place
  const at = await page.locator("main").evaluate((m) => m.scrollTop);
  await page.getByRole("link", { name: /Title 129/ }).click();
  await page.goBack();
  await expect.poll(() => page.locator("main").evaluate((m) => m.scrollTop)).toBeGreaterThan(at - 50);
});

test("pressing the chosen sort again turns it around", async ({ page }) => {
  const seen: URLSearchParams[] = [];
  await mock(page, seen);
  await page.goto("/");
  await page.getByRole("button", { name: "Sort: Title, Ascending" }).click();
  const by = page.getByRole("dialog", { name: "Sort and rating" }).getByRole("group", { name: "Sort by" });
  await by.getByRole("button", { name: "Recently read" }).click();
  await expect.poll(last(seen, "sort")).toBe("read");
  await by.getByRole("button", { name: "Recently read" }).click();
  await expect.poll(last(seen, "order")).toBe("asc");
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Sort: Recently read, Ascending" })).toBeVisible();
});

test("while managing, titles are picked one by one or all that match", async ({ page }) => {
  await mock(page, [], "editing");
  await page.goto("/?q=status%3Dcompleted");
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Select", exact: true }).click();
  await page.getByRole("checkbox", { name: /Title 3\b/ }).click();
  await expect(page.getByText("1 selected")).toBeVisible();
  await page.getByRole("button", { name: "All shown" }).click();
  await expect(page.getByText("43 selected")).toBeVisible();
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("checkbox")).toHaveCount(0);
});

test("a phone shows two covers a row and keeps the rest in sheets", async ({ page }) => {
  await page.setViewportSize(phone);
  const seen: URLSearchParams[] = [];
  await mock(page, seen, "editing");
  await page.goto("/");
  const one = (await page.getByRole("link", { name: /Title 1\b/ }).boundingBox())!;
  const two = (await page.getByRole("link", { name: /Title 2\b/ }).boundingBox())!;
  const three = (await page.getByRole("link", { name: /Title 3\b/ }).boundingBox())!;
  expect(two.y).toBe(one.y);
  expect(three.y).toBeGreaterThan(one.y + one.height);
  await expect(page.getByRole("button", { name: "Next" })).toHaveCount(0);
  await page.getByRole("button", { name: "Filters" }).click();
  // the order is the first of the filters; there is no button of its own
  await expect(page.getByRole("button", { name: /^Sort:/ })).toHaveCount(0);
  const panel = page.getByRole("dialog", { name: "Sort and filter" });
  await panel.getByRole("button", { name: /^Sort by/ }).click();
  await panel.getByRole("button", { name: "Recently read" }).click();
  await expect.poll(last(seen, "sort")).toBe("read");
  await panel.getByRole("button", { name: /^Recently read/ }).click();
  await expect.poll(last(seen, "order")).toBe("asc");
  await panel.getByRole("button", { name: /^Status ?Any/ }).click();
  await panel.getByRole("button", { name: "Completed" }).click();
  await panel.getByRole("button", { name: "Show 43 titles" }).click();
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Group by" }).click();
  await page.getByRole("dialog", { name: "Group by" }).getByRole("switch", { name: "Status" }).click();
  await page.getByRole("dialog", { name: "Group by" }).getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("heading", { name: "Completed" })).toBeVisible();
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Select" }).click();
  await expect(page.getByRole("button", { name: "All shown" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("a phone returns to the same place with Back", async ({ page }) => {
  await page.setViewportSize(phone);
  await mock(page, []);
  await page.goto("/");
  await expect(page.getByText("Title 1", { exact: true })).toBeVisible();
  await expect(async () => {
    await page.evaluate(() => window.scrollTo(0, document.scrollingElement!.scrollHeight));
    await expect(page.getByText("Title 100", { exact: true })).toBeAttached({ timeout: 300 });
  }).toPass();
  await page.getByRole("link", { name: /Title 90/ }).click();
  await expect(page).toHaveURL(/series\/90/);
  await page.goBack();
  await expect(page.getByRole("link", { name: /Title 90/ })).toBeInViewport();
});

test("the search bar completes filters while typing", async ({ page }, info) => {
  const seen: URLSearchParams[] = [];
  await mock(page, seen);
  await page.goto("/");
  await search(page).click();
  const offered = page.getByRole("listbox", { name: "Suggestions" }).getByRole("option");
  await expect(offered.first()).toBeVisible();
  await search(page).pressSequentially("compl");
  await expect(offered.first()).toContainText("status=completed");
  await page.screenshot({ path: info.outputPath("suggest.png") });
  await search(page).press("Tab");
  await expect(search(page)).toHaveValue("status=completed ");
  await search(page).pressSequentially("chapters");
  await expect(offered.first()).toContainText("chapters>");
  await search(page).press("Tab");
  await search(page).pressSequentially("5");
  await expect.poll(last(seen, "q")).toBe("status=completed chapters>5");
});
