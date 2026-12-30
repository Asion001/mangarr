import { expect, test, type Page } from "@playwright/test";

type Bulk = { action: string; ids: number[] };
const names = ["", "Steel Lantern", "Paper Cranes at Dusk", "The Quiet Orchard", "Hollow Crown Academy"];
const pending = (s: string) => s === "queued" || s === "paused";
const job = (id: number, seriesId: number, chapter: number, status = "queued", more: object = {}) => ({
  id, kind: "download", seriesId, seriesTitle: names[seriesId], chapterId: id, releaseId: id, chapter: String(chapter), numberSort: chapter,
  sourceName: id % 2 ? "Lantern Scans" : "Harbor Manga", scanlator: "Tide Team", status, rank: id * 1024, priority: 0, place: 0, profile: "Default",
  progress: 50, pagesDone: 12, pagesTotal: 24, attempt: status === "failed" ? 3 : 0, isUpgrade: false, error: status === "failed" ? "The source answered 503 for page 4." : "",
  createdAt: "2026-09-20T00:00:00Z", updatedAt: "2026-09-20T00:00:00Z", notBefore: "2026-09-20T00:00:00Z",
  requestedBy: id % 3 ? { kind: "auto", via: "auto" } : { kind: "user", name: "Mika", via: "reading" }, ...more,
});
type Job = ReturnType<typeof job>;

async function fixture(page: Page, path = "/activity/downloads", options: { paused?: boolean; account?: object } = {}) {
  await page.addInitScript(() => localStorage.getItem("mangarr:ui:anonymous:0") ?? localStorage.setItem("mangarr:ui:anonymous:0", JSON.stringify({ locale: "en", mode: "editing" })));
  let jobs = [
    job(1, 1, 21, "failed"), ...Array.from({ length: 11 }, (_, i) => job(2 + i, 1, 22 + i)),
    job(20, 2, 22, "failed"), job(30, 3, 23, "downloading"), ...Array.from({ length: 6 }, (_, i) => job(31 + i, 3, 24 + i, i === 5 ? "paused" : "queued")),
    ...Array.from({ length: 148 }, (_, i) => job(100 + i, 4, i + 1)),
  ];
  const calls: Bulk[] = [];
  const asked: URL[] = [];
  const placed = () => {
    let place = 0;
    return jobs.map((j) => ({ ...j, place: pending(j.status) ? ++place : 0 }));
  };
  const find = (url: URL) => {
    const q = url.searchParams.get("q") ?? "";
    const id = Number(url.searchParams.get("seriesId") ?? 0);
    const status = q.match(/status=(\S+)/)?.[1].split(",");
    const over = Number(q.match(/chapter>(\d+)/)?.[1] ?? 0);
    const under = Number(q.match(/chapter<(\d+)/)?.[1] ?? 1e9);
    return placed().filter((j) => (!id || j.seriesId === id) && (!status || status.includes(j.status)) && j.numberSort > over && j.numberSort < under);
  };
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const at = url.pathname;
    const json = (body: unknown) => route.fulfill({ json: body });
    if (at.endsWith("/auth/status")) return json({ authenticated: true, authDisabled: true, account: options.account ?? { kind: "anonymous", id: 0, permissions: ["admin"] } });
    if (at.endsWith("/queue/bulk")) {
      const call = route.request().postDataJSON() as Bulk;
      calls.push(call);
      const mine = (j: Job) => call.ids.includes(j.id);
      if (call.action === "remove") jobs = jobs.filter((j) => !mine(j));
      if (call.action === "top") jobs = [...jobs.filter((j) => mine(j) && pending(j.status)), ...jobs.filter((j) => !mine(j) || !pending(j.status))];
      if (call.action === "retry") jobs = jobs.map((j) => (mine(j) ? { ...j, status: "queued", error: "", attempt: 0 } : j));
      return json({ affected: call.ids.length });
    }
    if (at.endsWith("/queue/filters")) return json({ requesters: [{ value: "5", by: { kind: "user", name: "Mika" } }, { value: "auto", by: { kind: "auto" } }], sources: [{ value: "1:lantern", name: "Lantern Scans" }] });
    if (at.endsWith("/queue/keys")) return json(find(url).map((j) => ({ id: j.id, seriesId: j.seriesId })));
    if (at.endsWith("/queue/titles")) {
      asked.push(url);
      const found = find(url);
      return json([...new Set(found.map((j) => j.seriesId))].map((id) => {
        const own = found.filter((j) => j.seriesId === id);
        const running = own.filter((j) => j.status === "downloading");
        const waiting = own.filter((j) => pending(j.status));
        return { seriesId: id, title: names[id], count: own.length, failed: own.filter((j) => j.status === "failed").length, running: running.length, paused: own.filter((j) => j.status === "paused").length, waiting: waiting.length, place: waiting[0]?.place ?? 0, now: running.map((j) => ({ chapter: j.chapter, status: j.status })) };
      }).sort((a, b) => Number(!a.failed) - Number(!b.failed) || Number(!a.running) - Number(!b.running) || (a.place || 1e9) - (b.place || 1e9)));
    }
    if (at.endsWith("/queue")) {
      asked.push(url);
      const found = find(url);
      const [n, size] = [Number(url.searchParams.get("page") || 1), Number(url.searchParams.get("pageSize") || 50)];
      return json({ revision: 1, page: n, pageSize: size, total: found.length, all: jobs.length, counts: { queued: 160 }, seriesTotals: {}, state: { paused: !!options.paused, quiet: {} }, items: found.slice((n - 1) * size, n * size) });
    }
    if (at.endsWith("/health")) return json({ checks: [] });
    return json([]);
  });
  await page.goto(path);
  return { calls, asked };
}
const titles = (page: Page) => page.getByRole("navigation", { name: "Titles" });
const cells = (page: Page, chapter: number) => page.getByRole("row").filter({ has: page.getByRole("checkbox", { name: `Select Chapter ${chapter}`, exact: true }) });
const toolbar = (page: Page) => page.getByRole("toolbar", { name: "Selection" });

test("titles stand on the left, one title's chapters on the right", async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { calls } = await fixture(page);
  await expect(page.getByText("4 titles, 168 chapters")).toBeVisible();
  await expect(titles(page).getByRole("heading")).toHaveText(["Needs attention2", "Now1", "Up next1"]);
  await expect(titles(page)).toContainText("1 failed, next is #1");
  await expect(titles(page)).toContainText("Downloading chapter 23");
  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { name: "Steel Lantern" })).toBeVisible();
  await expect(page.getByRole("row")).toHaveCount(13);
  await expect(cells(page, 21)).toContainText(/Failed.*The source answered 503 for page 4\. Tried 4 times\./);
  await expect(cells(page, 22)).toContainText(/#1.*Queued.*Automatic.*Harbor Manga.*Tide Team/);
  await page.screenshot({ path: info.outputPath("queue.png") });
  await cells(page, 21).getByRole("button", { name: "Retry" }).click();
  await expect.poll(() => calls.at(-1)).toEqual({ action: "retry", ids: [1] });
  await titles(page).getByRole("button", { name: /Hollow Crown Academy/ }).click();
  await expect(page).toHaveURL(/title=4/);
  await expect(main.getByText("148 chapters, next is #19")).toBeVisible();
  // a long title loads the rest as you scroll
  await expect(page.getByRole("row")).toHaveCount(101);
  await cells(page, 100).scrollIntoViewIfNeeded();
  await expect(page.getByRole("row")).toHaveCount(149);
  await main.getByRole("button", { name: "Move to top" }).click();
  await expect.poll(() => calls.at(-1)?.ids.length).toBe(148);
  expect(calls.at(-1)?.action).toBe("top");
  await expect(main.getByText("148 chapters, next is #1", { exact: true })).toBeVisible();
});

test("a range is typed, selected across titles and acted on at once", async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { calls } = await fixture(page);
  await page.getByRole("combobox", { name: "Search" }).fill("chapter>24 chapter<27");
  await expect(page.getByText("3 titles, 6 chapters")).toBeVisible();
  await page.getByRole("button", { name: "Select all 6" }).click();
  await expect(toolbar(page)).toContainText("6 selected");
  await page.getByRole("combobox", { name: "Search" }).waitFor({ state: "detached" });
  await toolbar(page).getByRole("button", { name: "Move", exact: true }).click();
  await page.screenshot({ path: info.outputPath("selected.png") });
  await page.getByRole("menuitem", { name: "Move up" }).click();
  await expect.poll(() => calls.at(-1)?.action).toBe("up");
  expect(calls.at(-1)?.ids).toHaveLength(6);
  await toolbar(page).getByRole("button", { name: "Remove", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Remove", exact: true }).click();
  await expect.poll(() => calls.at(-1)?.action).toBe("remove");
  await expect(toolbar(page)).toHaveCount(0);
});

test("a title is ticked whole from the left", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await fixture(page);
  await titles(page).getByRole("checkbox", { name: "Select Hollow Crown Academy" }).click();
  await expect(toolbar(page)).toContainText("148 selectedHollow Crown Academy (all 148)");
  await cells(page, 22).getByRole("checkbox").check();
  await expect(titles(page)).toContainText("1 of 12");
});

test("without groups each row names its title, and columns sort on the server", async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { asked } = await fixture(page);
  await page.getByRole("button", { name: "Group by" }).click();
  await page.getByRole("dialog").getByRole("checkbox", { name: "Title", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(titles(page)).toHaveCount(0);
  await expect(page.getByRole("row").nth(1)).toContainText("Steel LanternChapter 21");
  await expect(page.getByRole("navigation", { name: "Pages" })).toContainText("1 to 50 of 168 chapters");
  await page.getByRole("columnheader", { name: "Source" }).getByRole("button").click();
  await expect.poll(() => asked.at(-1)?.searchParams.get("sort")).toBe("source");
  await page.screenshot({ path: info.outputPath("flat.png") });
});

test("links from health and Sources still filter, and a paused queue says so", async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { asked } = await fixture(page, "/activity/downloads?status=failed&source=1:lantern", { paused: true });
  await expect(page.getByRole("combobox", { name: "Search" })).toHaveValue("status=failed source=1:lantern");
  await expect.poll(() => asked.at(-1)?.searchParams.get("q")).toBe("status=failed source=1:lantern");
  await expect(page.getByText("Queue paused")).toBeVisible();
  await expect(page.getByText("2 titles, 2 chapters")).toBeVisible();
  await page.screenshot({ path: info.outputPath("paused.png") });
});

test("a watcher sees the queue and changes nothing", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await fixture(page, "/activity/processing", { account: { kind: "user", id: 4, permissions: ["library.read", "activity.view"] } });
  await expect(page.getByRole("row")).toHaveCount(13);
  await expect(page.getByRole("main").getByRole("checkbox")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Retry|Pause|Move/ })).toHaveCount(0);
});

test("on a phone titles come first, then their chapters", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { calls } = await fixture(page);
  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { name: "Up next" })).toBeVisible();
  await page.screenshot({ path: info.outputPath("phone-titles.png") });
  await main.getByRole("button", { name: /Steel Lantern/ }).click();
  await expect(main.getByText("12 chapters, 1 failed, next is #1")).toBeVisible();
  await page.screenshot({ path: info.outputPath("phone-chapters.png") });
  await main.getByRole("button", { name: /Chapter 21/ }).click();
  await page.screenshot({ path: info.outputPath("phone-chapter.png") });
  await page.getByRole("dialog").getByRole("button", { name: "Retry" }).click();
  await expect.poll(() => calls.at(-1)).toEqual({ action: "retry", ids: [1] });
  await main.getByRole("button", { name: "Select", exact: true }).click();
  await main.getByRole("button", { name: "Select all 12" }).click();
  await expect(toolbar(page)).toContainText("12 selected");
  await page.screenshot({ path: info.outputPath("phone-selected.png") });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await main.getByRole("button", { name: "Done" }).click();
  await page.goBack();
  await expect(main.getByRole("heading", { name: "Up next" })).toBeVisible();
});

test("the open title's cover and name lead to its page", async ({ page }) => {
  await fixture(page);
  const head = page.getByRole("heading", { name: "Steel Lantern" });
  await expect(head).toBeVisible();
  await head.getByRole("link", { name: "Steel Lantern" }).click();
  await expect(page).toHaveURL(/\/series\/1$/);
  await page.goBack();
  // titles as headings in the table: the name opens the title, the arrow folds
  await page.getByRole("button", { name: "Group by" }).click();
  await page.getByRole("dialog", { name: "Group by" }).getByRole("checkbox", { name: /left/ }).click();
  await page.keyboard.press("Escape");
  const fold = page.getByRole("button", { name: "Title: Steel Lantern" });
  await fold.click();
  await expect(fold).toHaveAttribute("aria-expanded", "false");
  await page.getByRole("table").getByRole("link", { name: "Steel Lantern" }).click();
  await expect(page).toHaveURL(/\/series\/1$/);
});

test("on a phone the title above its chapters leads to its page", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixture(page);
  await page.getByRole("button", { name: /Steel Lantern/ }).click();
  await page.getByRole("link", { name: /Steel Lantern/ }).click();
  await expect(page).toHaveURL(/\/series\/1$/);
});
