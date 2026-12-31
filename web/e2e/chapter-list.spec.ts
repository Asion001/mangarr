import { expect, test, type Page } from "@playwright/test";

const series = {
  id: 1, workId: 1, title: "Steel Lantern", sortTitle: "steel lantern", status: "ongoing", monitored: true, monitorNew: "all",
  rootFolderId: 1, path: "Steel Lantern", profileId: 1, language: "en", sourcePriorityMode: "inherit", readingDirection: "rtl",
  tags: [], metadata: {}, addOptions: { pending: false }, addedAt: "2026-09-01T00:00:00Z", updatedAt: "2026-09-01T00:00:00Z",
  coverUrl: "", following: false, sources: [], editions: [],
  reading: { nextUnread: { chapterId: 20, number: "20", page: 14 } },
  stats: { chapterCount: 98, monitoredCount: 98, fileCount: 92, missingCount: 6, cleanedCount: 0, sizeOnDisk: 0, spaceSaved: 0, lastChapter: 98, readCount: 19, inProgressCount: 1 },
};
const release = (id: number, sourceName = "Lantern Scans") => ({ id, sourceName, priority: 1, name: `Chapter ${id}`, uploadDate: "2026-09-01T00:00:00Z", removed: false, blocklisted: false });
const me = (completed: boolean, page: number) => [{ userId: 1, name: "me", completed, page, readAt: "2026-09-01T00:00:00Z" }];
// newest first, as the server sends them
const chapters = Array.from({ length: 98 }, (_, i) => {
  const n = 98 - i;
  const base = { id: n, seriesId: 1, number: String(n), numberSort: n, title: n % 2 ? `The ${n}th lamp` : "", monitored: n !== 95, releaseDate: "2026-09-01T00:00:00Z", readBy: n < 20 ? me(true, 22) : n === 20 ? me(false, 14) : [], new: n > 96 };
  if (n === 98) return { ...base, state: "missing", releases: [] };
  if (n === 97) return { ...base, state: "downloading", releases: [release(n)], job: { id: 9, status: "downloading", priority: 0, progress: 40 } };
  if (n === 96) return { ...base, state: "failed", releases: [release(n)], job: { id: 8, status: "failed", priority: 0, progress: 0, error: "The site answered 503 for page 7" } };
  if (n > 92) return { ...base, state: "missing", releases: [release(n), release(n + 200, "Harbor Manga")] };
  return { ...base, state: "imported", releases: [release(n)], file: { id: n, pageCount: 22, size: 40_000_000 + n, format: "cbz", sourceName: "Lantern Scans", avgWidth: 1200, upscaled: false, processState: "done" } };
});

async function open(page: Page, mode: "reading" | "editing", posts: { path: string; body: unknown }[] = []) {
  await page.addInitScript((m) => localStorage.getItem("mangarr:ui:anonymous:0") ?? localStorage.setItem("mangarr:ui:anonymous:0", JSON.stringify({ locale: "en", mode: m })), mode);
  await page.route("**/api/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^.*\/api\/v1/, "");
    if (route.request().method() !== "GET") {
      posts.push({ path, body: route.request().postDataJSON() });
      return route.fulfill({ json: {} });
    }
    if (path === "/auth/status") return route.fulfill({ json: { authenticated: true, authDisabled: true, account: { kind: "anonymous", id: 0, permissions: ["admin"] } } });
    if (path === "/series/1/chapters") return route.fulfill({ json: chapters });
    if (path === "/series/1") return route.fulfill({ json: series });
    if (path === "/queue") return route.fulfill({ json: { total: 0, state: { paused: false }, items: [] } });
    if (path === "/reading/shelf") return route.fulfill({ json: { items: [] } });
    if (path === "/recycle-bin") return route.fulfill({ json: { items: [], total: 0 } });
    if (path === "/health") return route.fulfill({ json: { checks: [] } });
    return route.fulfill({ json: [] });
  });
  await page.goto("/series/1");
}
const list = (page: Page) => page.getByRole("region", { name: "Chapters", exact: true });
const row = (page: Page, n: number) => page.locator(`[data-row="${n}"]`);
const phone = { width: 390, height: 844 };

test("while reading, a chapter offers one thing to do and says how far you are", async ({ page }) => {
  await open(page, "reading");
  // it opens on the page with the chapter to read next, without scrolling the title away
  await expect(row(page, 20)).toContainText("Page 14 of 22");
  expect(await page.locator("main").evaluate((m) => m.scrollTop)).toBe(0);
  await expect(row(page, 20).getByRole("link", { name: "Continue" })).toHaveAttribute("href", "/read/20");
  await expect(row(page, 19).getByRole("link", { name: "Read again" })).toBeVisible();
  await expect(row(page, 21).getByRole("link", { name: "Read", exact: true })).toBeVisible();
  // nothing about files, and nothing to tick
  await expect(list(page).getByRole("checkbox")).toHaveCount(0);
  await expect(list(page)).not.toContainText("Lantern Scans");
  await page.getByRole("button", { name: "Previous" }).click();
  await expect(row(page, 98)).toContainText("New");
  await expect(row(page, 98).getByRole("link")).toHaveCount(0);
});

test("while managing, a chapter shows its download and what is wrong with it", async ({ page }) => {
  const posts: { path: string; body: unknown }[] = [];
  await open(page, "editing", posts);
  await page.getByRole("button", { name: "Previous" }).click();
  await expect(row(page, 98)).toContainText("No source has it");
  await expect(row(page, 98).getByRole("button", { name: "Search" })).toBeVisible();
  await expect(row(page, 96)).toContainText("The site answered 503 for page 7");
  await expect(row(page, 96).getByRole("button", { name: "Try again" })).toBeVisible();
  await expect(row(page, 92)).toContainText("22 pages");
  await row(page, 95).getByRole("button", { name: "Download" }).click();
  await expect.poll(() => posts).toEqual([{ path: "/series/1/search", body: { chapterIds: [95] } }]);
  await expect(list(page)).toContainText("98 chapters, 92 downloaded");
  // releases are compared in a window of their own
  await row(page, 95).getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Compare 2 releases" }).click();
  await expect(page.getByRole("dialog", { name: "Chapter 95" })).toContainText("Harbor Manga");
});

test("a typed filter and Select all pick the chapters to work on", async ({ page }) => {
  const posts: { path: string; body: unknown }[] = [];
  await open(page, "editing", posts);
  await list(page).getByRole("combobox", { name: "Search" }).fill("status=missing chapter>93");
  await expect(list(page)).toContainText("2 of 98 chapters");
  await list(page).getByRole("button", { name: "Select all 2" }).click();
  const bar = page.getByRole("toolbar", { name: "Selection" });
  await expect(bar).toContainText("2 selected");
  await bar.getByRole("button", { name: "Download" }).click();
  await expect.poll(() => posts).toEqual([{ path: "/series/1/search", body: { chapterIds: [95, 94] } }]);
});

test("on a phone a row opens a sheet with everything for that chapter", async ({ page }) => {
  await page.setViewportSize(phone);
  await open(page, "reading");
  await expect(list(page).getByRole("button", { name: "Select" })).toHaveCount(0);
  await row(page, 95).getByRole("button", { name: "More actions" }).click();
  const sheet = page.getByRole("dialog", { name: "Chapter 95" });
  await expect(sheet.getByRole("link", { name: "Read", exact: true })).toBeVisible();
  await expect(sheet.getByRole("button", { name: "Mark read" })).toBeVisible();
  await expect(sheet.getByRole("button", { name: "Stop monitoring" })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("on a phone, Select picks chapters and the bar has the rest under More", async ({ page }) => {
  await page.setViewportSize(phone);
  const posts: { path: string; body: unknown }[] = [];
  await open(page, "editing", posts);
  await list(page).getByRole("button", { name: "Select", exact: true }).click();
  await row(page, 91).click();
  await row(page, 90).click();
  const bar = page.getByRole("toolbar", { name: "Selection" });
  await expect(bar).toContainText("2 selected");
  // the bar covers the tab bar while chapters are selected
  const box = await bar.boundingBox();
  expect(box!.y + box!.height).toBeGreaterThanOrEqual(phone.height - 1);
  await bar.getByRole("button", { name: "Mark read" }).click();
  await expect.poll(() => posts.map((p) => p.path)).toEqual(["/read/chapters/91/mark", "/read/chapters/90/mark"]);
  posts.length = 0;
  // chapters already processed are processed again when asked for
  await bar.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Process again" }).click();
  await expect.poll(() => posts).toEqual([{ path: "/commands", body: { name: "ProcessExisting", body: { seriesId: 1, chapterIds: [91, 90], force: true } } }]);
});

test("Up next goes to the chapter to read, however far down it is", async ({ page }) => {
  await page.setViewportSize(phone);
  await open(page, "reading");
  await expect(row(page, 98)).toBeVisible();
  await list(page).getByRole("button", { name: "More actions", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Up next: 20" }).click();
  await expect(row(page, 20)).toBeInViewport();
});

test("another page starts at the top of the list", async ({ page }) => {
  await open(page, "reading");
  await expect(row(page, 20)).toBeVisible();
  await page.getByRole("button", { name: "Previous" }).click();
  await expect(row(page, 98)).toBeInViewport();
});

test("columns fit their dates, and dragging an edge changes one of them for good", async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 800 });
  await open(page, "editing");
  await expect(row(page, 20)).toBeVisible();
  const box = page.locator("[data-scroller]");
  const fits = () => box.evaluate((el) => el.scrollWidth <= el.clientWidth);
  expect(await fits()).toBe(true);
  const width = (name: string) => page.getByRole("columnheader", { name }).evaluate((th: HTMLElement) => th.offsetWidth);
  const [source, status] = [await width("Source"), await width("Status")];
  const edge = page.getByRole("separator", { name: "Width of Source" });
  await edge.scrollIntoViewIfNeeded();
  const at = (await edge.boundingBox())!;
  await page.mouse.move(at.x + 5, at.y + 10);
  await page.mouse.down();
  await page.mouse.move(at.x - 35, at.y + 10, { steps: 4 });
  await page.mouse.up();
  await expect.poll(() => width("Source")).toBe(source - 40);
  expect(await width("Status")).toBe(status);
  // a name cut off says all of itself on hover
  const cell = row(page, 20).getByText("Lantern Scans");
  await cell.hover();
  await expect(cell).toHaveAttribute("title", "Lantern Scans");
  await page.reload();
  await expect(row(page, 20)).toBeVisible();
  await expect.poll(() => width("Source")).toBe(source - 40);
  await edge.focus();
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => width("Source")).toBe(source - 24);
  await page.getByRole("button", { name: "Table settings" }).click();
  await page.getByRole("button", { name: "Reset to default" }).click();
  await expect.poll(() => width("Source")).toBe(source);
});

test("the table settings say how many rows a page has", async ({ page }) => {
  await open(page, "editing");
  await page.getByRole("button", { name: "Table settings" }).click();
  await page.getByRole("radio", { name: "25" }).click();
  await expect(page.getByText("1 to 25 of 98 chapters")).toBeVisible();
  await expect(page.locator("[data-row]")).toHaveCount(25);
  await page.reload();
  // it opens on the page with the chapter to read next
  await expect(page.getByText("Page 4 of 4")).toBeVisible();
  await page.getByRole("button", { name: "Table settings" }).click();
  await page.getByRole("radio", { name: "100" }).click();
  await expect(page.locator("[data-row]")).toHaveCount(98);
});

test("a click anywhere on a chapter reads it, and ticks it once some are ticked", async ({ page }) => {
  await open(page, "editing");
  await row(page, 20).locator("td").nth(3).click();
  await expect(page).toHaveURL(/\/read\/20$/);
  await page.goBack();
  // beside the box or a button nothing opens
  await row(page, 20).locator("td").last().click({ position: { x: 2, y: 2 } });
  await row(page, 20).locator("td").first().click({ position: { x: 2, y: 2 } });
  await expect(page).toHaveURL(/\/series\/1/);
  await row(page, 20).getByRole("checkbox").click();
  await row(page, 18).locator("td").nth(3).click();
  await expect(page).toHaveURL(/\/series\/1/);
  await expect(row(page, 18).getByRole("checkbox")).toBeChecked();
});

test("choosing from a row's menu does only that", async ({ page }) => {
  const posts: { path: string; body: unknown }[] = [];
  await open(page, "editing", posts);
  await row(page, 20).getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Mark read" }).click();
  await expect.poll(() => posts.length).toBeGreaterThan(0);
  await expect(page).toHaveURL(/\/series\/1/);
});

test("on a phone a tap reads the chapter; one with nothing to read opens its sheet", async ({ page }, info) => {
  await page.setViewportSize(phone);
  await open(page, "editing");
  await row(page, 98).click();
  await expect(page.getByRole("dialog", { name: "Chapter 98" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await list(page).scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("tap-phone.png") });
  await row(page, 95).getByRole("link").click();
  await expect(page).toHaveURL(/\/read\/95$/);
});
