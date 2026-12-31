import { expect, test, type Page } from "@playwright/test";

const names = ["Ember & Ash", "Ferry to Nowhere", "Glass Garden", "Hollow Crown Academy", "Kitchen of the Seven Winds", "Last Train to Kesuna", "Ninth Moon Courier", "Paper Cranes at Dusk"];
const states = ["ongoing", "completed", "completed", "completed", "ongoing", "cancelled", "ongoing", "hiatus"];
const all = Array.from({ length: 60 }, (_, i) => {
  const missing = [9, 0, 2, 0, 3, 1, 4, 1][i % 8];
  const chapters = 12 + i * 5;
  return {
    id: i + 1, title: i < 8 ? names[i] : `Title ${i + 1}`, sortTitle: String(i).padStart(3, "0"), status: states[i % 8], monitored: i % 8 !== 5, monitorNew: "all", rootFolderId: 1, path: `Title ${i + 1}`, profileId: 1, language: "ja", sourcePriorityMode: "inherit", readingDirection: "rtl", tags: [],
    metadata: { year: 2010 + (i % 9), authors: ["Kim Doe"], ratings: { anilist: { score: 80, max: 100, votes: 100 + i } } }, addOptions: { pending: false }, addedAt: "2026-09-17T00:00:00Z", updatedAt: "2026-09-17T00:00:00Z", coverUrl: "", following: false, sourceCount: 2, addedBy: { kind: "user", name: "Alex" },
    stats: { chapterCount: chapters, monitoredCount: chapters, fileCount: chapters - missing, missingCount: missing, cleanedCount: 0, sizeOnDisk: 4e8 * (i + 1), spaceSaved: 0, lastChapter: chapters, readCount: 2, inProgressCount: 0 },
  };
});

async function mock(page: Page, { mode = "editing", permissions = ["admin"] } = {}) {
  const seen: URLSearchParams[] = [];
  const sent: { path: string; body: unknown }[] = [];
  await page.addInitScript((m) => {
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    localStorage.setItem("seriesView", "table");
    localStorage.setItem("mangarr:ui:anonymous:0", JSON.stringify({ locale: "en", mode: m }));
  }, mode);
  await page.route("**/api/v1/**", (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace("/api/v1", "");
    if (route.request().method() !== "GET") {
      sent.push({ path, body: route.request().postDataJSON() });
      return route.fulfill({ json: { updated: 1, moves: 0 } });
    }
    if (path === "/auth/status") return route.fulfill({ json: { authenticated: true, authDisabled: true, account: { kind: "anonymous", id: 0, permissions } } });
    if (path === "/rootfolders") return route.fulfill({ json: [{ id: 1, name: "Manga", path: "/manga", languages: ["ja"] }] });
    if (path === "/profiles") return route.fulfill({ json: [{ id: 1, name: "Small files" }] });
    if (path === "/me/lists") return route.fulfill({ json: { statuses: [], lists: [] } });
    if (path === "/reading/shelf") return route.fulfill({ json: { items: [] } });
    if (path === "/health") return route.fulfill({ json: { checks: [] } });
    if (path === "/series/search") {
      const p = url.searchParams;
      seen.push(p);
      let items = [...all];
      if (p.get("q")) items = items.filter((s) => s.status === "completed");
      if (p.get("group") === "status") items.sort((a, b) => a.status.localeCompare(b.status));
      const [n, size] = [Number(p.get("page") ?? 1), Number(p.get("pageSize"))];
      return route.fulfill({ json: { page: n, pageSize: size, total: items.length, totalSize: 26.1e9, languages: ["ja"], genres: [], genreCounts: {}, scoreFrom: "average", scoreProviders: [], hiddenByVotes: 0, items: items.slice((n - 1) * size, n * size) } });
    }
    return route.fulfill({ json: [] });
  });
  return { seen, sent };
}

/** chooseView switches between covers and the table in the View menu. */
async function chooseView(page: Page, name: "Covers" | "Table") {
  await page.getByRole("button", { name: "View", exact: true }).click();
  await page.getByRole("dialog", { name: "View" }).getByRole("radio", { name }).click();
  await page.keyboard.press("Escape");
}

test("column titles sort by what they show, and a third press goes back", async ({ page }, info) => {
  const { seen } = await mock(page);
  await page.goto("/");
  const table = page.getByRole("table", { name: "Series" });
  await expect(table.getByRole("link", { name: "Ember & Ash" })).toBeVisible();
  await expect(table.getByRole("row", { name: /Ember & Ash/ })).toContainText("3 of 12");
  await page.screenshot({ path: info.outputPath("table.png") });
  const by = () => `${seen.at(-1)?.get("sort")} ${seen.at(-1)?.get("order")}`;
  const size = table.getByRole("columnheader", { name: "Size" }).getByRole("button");
  await size.click();
  await expect.poll(by).toBe("size desc");
  await size.click();
  await expect.poll(by).toBe("size asc");
  await size.click();
  await expect(table.getByRole("columnheader", { name: "Title" })).toHaveAttribute("aria-sort", "ascending");
  await page.getByRole("button", { name: "Table settings" }).click();
  const settings = page.getByRole("dialog", { name: "Table settings" });
  for (const name of ["Votes", "Added by", "Authors", "Library"]) await settings.getByRole("checkbox", { name, exact: true }).check();
  await settings.getByRole("button", { name: "Done" }).click();
  await expect(table.getByRole("row", { name: /Ember & Ash/ })).toContainText("Alex");
  await table.getByRole("columnheader", { name: "Votes" }).getByRole("button").click();
  await expect.poll(by).toBe("votes desc");
  await table.getByRole("columnheader", { name: "Library" }).getByRole("button").click();
  await expect.poll(by).toBe("library asc");
  await page.screenshot({ path: info.outputPath("wide.png") });
});

test("titles stand under headings when grouped, and Back returns to the same place", async ({ page }, info) => {
  await mock(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Group by" }).click();
  await page.getByRole("dialog", { name: "Group by" }).getByRole("checkbox", { name: "Status" }).check();
  await page.keyboard.press("Escape");
  const table = page.getByRole("table", { name: "Series" });
  await expect(table.getByRole("button", { name: /^Cancelled/ })).toBeVisible();
  await page.screenshot({ path: info.outputPath("grouped.png") });
  await table.getByRole("button", { name: /^Cancelled/ }).click();
  await expect(table.getByRole("link", { name: "Last Train to Kesuna" })).toHaveCount(0);
  const box = page.locator("[data-scroller]");
  await box.evaluate((b) => b.scrollTo(0, 900));
  await table.getByRole("link").nth(20).click();
  await expect(page).toHaveURL(/series\//);
  await page.goBack();
  await expect.poll(() => box.evaluate((b) => b.scrollTop)).toBeGreaterThan(600);
});

test("a selection takes the search row's place and asks before it changes titles", async ({ page }, info) => {
  const { sent } = await mock(page);
  await page.goto("/");
  await page.getByRole("checkbox", { name: "Select Ember & Ash" }).check();
  await page.getByRole("checkbox", { name: "Select Glass Garden" }).check();
  await page.getByRole("checkbox", { name: "Select Kitchen of the Seven Winds" }).check();
  const bar = page.getByRole("toolbar", { name: "Selection" });
  await expect(bar).toContainText("3 selected");
  await expect(bar).toContainText("Ember & Ash, Glass Garden +1");
  await expect(page.getByRole("combobox", { name: "Search" })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("selected.png") });
  await bar.getByRole("button", { name: "Monitor" }).click();
  await page.getByRole("menuitem", { name: "Unmonitor" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Apply" }).click();
  await expect.poll(() => sent.at(-1)).toEqual({ path: "/series/editor", body: { seriesIds: [1, 3, 5], monitored: false } });
  await bar.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Profile…" }).click();
  await page.getByRole("dialog").getByLabel("Profile").selectOption("Small files");
  await page.getByRole("dialog").getByRole("button", { name: "Apply" }).click();
  await expect.poll(() => sent.at(-1)?.body).toEqual({ seriesIds: [1, 3, 5], profileId: 1 });
  await bar.getByRole("button", { name: "Clear" }).click();
  // everything the search found, also on the other page
  await page.getByRole("checkbox", { name: "Select all" }).check();
  await bar.getByRole("button", { name: "Select all 60" }).click();
  await expect(bar).toContainText("60 selected");
  await bar.getByRole("button", { name: "Clear" }).click();
  // one title has the same actions behind its dots
  await page.getByRole("row", { name: /Ferry to Nowhere/ }).getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Refresh sources" }).click();
  await expect.poll(() => sent.at(-1)?.body).toEqual({ name: "RefreshSeries", body: { seriesIds: [2] } });
});

test("on a phone a row opens its title, and Select turns arrows into checkboxes", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { sent } = await mock(page);
  await page.goto("/");
  const row = page.getByRole("link", { name: /Ember & Ash/ });
  await expect(row).toContainText("3 of 12 chapters, ");
  await expect(row).toContainText("9 missing");
  await page.screenshot({ path: info.outputPath("phone.png") });
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await page.getByRole("checkbox", { name: /Ember & Ash/ }).click();
  await page.getByRole("checkbox", { name: /Hollow Crown/ }).click();
  await page.getByRole("button", { name: "Fill in the 2 between" }).click();
  const bar = page.getByRole("toolbar", { name: "Selection" });
  await expect(bar).toContainText("4 selected");
  await page.screenshot({ path: info.outputPath("phone-selected.png") });
  await bar.getByRole("button", { name: "Download" }).click();
  await expect.poll(() => sent.at(-1)?.body).toEqual({ name: "SearchMissing", body: { seriesIds: expect.arrayContaining([1, 2, 3, 4]) } });
  await page.getByRole("button", { name: "Done" }).click();
  await row.click();
  await expect(page).toHaveURL(/series\/1$/);
});

test("people who only read see the table without checkboxes and actions", async ({ page }) => {
  await mock(page, { mode: "reading", permissions: [] });
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Ember & Ash" })).toBeVisible();
  await expect(page.getByRole("checkbox")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "More actions" })).toHaveCount(0);
  await expect(page.getByRole("img", { name: "Not monitored" }).first()).toBeVisible();
});

test("covers have the same selection bar", async ({ page }, info) => {
  await mock(page);
  await page.goto("/");
  await chooseView(page, "Covers");
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Select", exact: true }).click();
  await page.getByRole("checkbox", { name: /Ember & Ash/ }).click();
  await page.getByRole("checkbox", { name: /Glass Garden/ }).click();
  await expect(page.getByRole("toolbar", { name: "Selection" })).toContainText("2 selected");
  await page.screenshot({ path: info.outputPath("covers.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("toolbar", { name: "Selection" }).getByRole("button", { name: "Download" })).toBeVisible();
  await page.screenshot({ path: info.outputPath("covers-phone.png") });
  await page.setViewportSize({ width: 820, height: 1100 });
  await page.getByRole("button", { name: "Clear" }).click();
  await chooseView(page, "Table");
  await expect(page.getByRole("table", { name: "Series" })).toBeVisible();
  await page.screenshot({ path: info.outputPath("tablet.png") });
});

test("beside the search box are only sort, view and a menu with the rest", async ({ page }) => {
  await mock(page);
  await page.goto("/");
  await chooseView(page, "Covers");
  const main = page.getByRole("main");
  for (const old of ["Select", "Add series", "Check now", "Group by", "Card settings"]) await expect(main.getByRole("button", { name: old, exact: true })).toHaveCount(0);
  await expect(main.getByRole("link", { name: "Add series" })).toHaveCount(0);
  await expect(main.getByRole("button", { name: /^Sort: / })).toBeVisible();
  await main.getByRole("button", { name: "More actions" }).click();
  await expect(page.getByRole("menuitem")).toHaveText(["Select", "Check now", "Add series"]);
  await page.getByRole("menuitem", { name: "Add series" }).click();
  await expect(page).toHaveURL(/\/add/);
});
