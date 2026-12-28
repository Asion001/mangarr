import { expect, test, type Page } from "@playwright/test";

type Move = { action: string; ids?: number[]; anchorId?: number; filter?: unknown };
const job = (id: number, status = "queued", seriesId = 1) => ({
  id, kind: "download", seriesId, seriesTitle: seriesId === 1 ? "Demo Series A" : "Demo Series B", chapter: String(id),
  numberSort: id, sourceName: "Demo source", scanlator: "", status, rank: id * 1024, priority: 99,
  progress: 35, pagesDone: 7, pagesTotal: 20, attempt: 0, isUpgrade: false, error: "",
  createdAt: "2026-09-20T00:00:00Z", updatedAt: "2026-09-20T00:00:00Z",
  requestedBy: id === 1 ? { kind: "user", name: "Mika", via: "reading" } : id === 3 ? { kind: "auto", via: "auto" } : { kind: "unknown" },
});

async function fixture(page: Page, options: { large?: boolean; conflict?: boolean; fail?: boolean } = {}) {
  await page.addInitScript(() => localStorage.setItem("mangarr:ui:anonymous:0", JSON.stringify({ locale: "en", mode: "editing" })));
  let jobs = options.large ? Array.from({ length: 102 }, (_, i) => job(i + 1)) : [job(9, "downloading"), job(1), job(2, "paused", 2), job(3), job(10, "failed")];
  let revision = 7;
  const moves: Move[] = [];
  const requests: URL[] = [];
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path.endsWith("/auth/status")) return route.fulfill({ json: { authenticated: true, authDisabled: true, account: { kind: "anonymous", id: 0, permissions: ["admin"] } } });
    if (path.endsWith("/queue/bulk")) {
      const move = route.request().postDataJSON() as Move;
      moves.push(move);
      if (options.fail) return route.fulfill({ status: 400, json: { detail: "Demo move rejected" } });
      const selected = jobs.filter((j) => move.ids?.includes(j.id) && ["queued", "paused"].includes(j.status));
      if (move.action === "sort") {
        const slots = jobs.flatMap((j, i) => selected.includes(j) ? [i] : []);
        const ordered = [...selected].sort((a, b) => a.numberSort - b.numberSort);
        slots.forEach((slot, i) => (jobs[slot] = ordered[i]));
        jobs = jobs.map((j, i) => ({ ...j, rank: (i + 1) * 1024 }));
        revision++;
        return route.fulfill({ json: { affected: selected.length } });
      }
      const rest = jobs.filter((j) => !selected.includes(j));
      let index = move.action === "top" ? rest.findIndex((j) => ["queued", "paused"].includes(j.status)) : rest.findIndex((j) => j.status === "failed");
      if (move.anchorId) index = rest.findIndex((j) => j.id === move.anchorId) + (move.action === "after" ? 1 : 0);
      rest.splice(index < 0 ? rest.length : index, 0, ...selected);
      jobs = rest.map((j, i) => ({ ...j, rank: (i + 1) * 1024 }));
      revision++;
      return route.fulfill({ json: { affected: selected.length } });
    }
    if (path.endsWith("/queue/filters")) return route.fulfill({ json: { requesters: [{ value: "5", by: { kind: "user", name: "Mika" } }, { value: "auto", by: { kind: "auto" } }], sources: [{ value: "1:demo", name: "Demo source" }] } });
    if (path.endsWith("/queue")) {
      requests.push(url);
      if (options.conflict && url.searchParams.has("revision")) return route.fulfill({ status: 409, json: { detail: "Queue order changed" } });
      const pageNumber = Number(url.searchParams.get("page") || 1);
      const size = Number(url.searchParams.get("pageSize") || 100);
      const kind = url.searchParams.get("kind") || "download";
      const statuses = url.searchParams.getAll("status").flatMap((s) => s.split(","));
      const by = url.searchParams.get("requestedBy");
      const q = url.searchParams.get("q");
      const found = jobs.filter((j) => (!by || j.requestedBy.name === "Mika") && (!q || j.chapter === q));
      const matching = found.filter((j) => !statuses.length || statuses.includes(j.status));
      return route.fulfill({ json: { revision, page: pageNumber, pageSize: size, total: matching.length, counts: Object.fromEntries(["queued", "paused", "downloading", "failed"].map((status) => [status, found.filter((j) => j.status === status).length])), state: { paused: false, quiet: {} }, items: matching.slice((pageNumber - 1) * size, pageNumber * size).map((j) => ({ ...j, kind })) } });
    }
    if (path.endsWith("/reading/shelf")) return route.fulfill({ json: { items: [] } });
    if (path.endsWith("/health")) return route.fulfill({ json: { checks: [] } });
    return route.fulfill({ json: [] });
  });
  return { moves, requests };
}
const row = (page: Page, id: number) => page.getByRole("row").filter({ has: page.getByRole("cell", { name: new RegExp(`Chapter ${id}$`) }) });
const upNext = (page: Page) => page.getByRole("region", { name: "Up next" }).locator("tbody > tr");
const toolbar = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

for (const mode of ["downloads", "processing"]) {
  test(`${mode}: positions, no row buttons, toolbar moves the selection`, async ({ page }, testInfo) => {
    const { moves } = await fixture(page);
    await page.goto(`/activity/${mode}?group=flat`);
    await expect(page.getByRole("region", { name: "Now" }).getByRole("row").filter({ hasText: "Chapter 9" })).toBeVisible();
    await expect(row(page, 1).getByRole("cell").nth(1)).toHaveText("1");
    await expect(row(page, 3).getByRole("cell").nth(1)).toHaveText("3");
    await expect(row(page, 1).getByRole("button")).toHaveCount(0);
    await expect(row(page, 1)).toContainText(/Mika.*, while reading/);
    await expect(row(page, 3)).toContainText("Automatic");
    await expect(row(page, 9)).toContainText("Not recorded");
    // the actions show once something is selected
    await expect(toolbar(page, "Up")).toHaveCount(0);
    await row(page, 2).getByRole("checkbox").check();
    await page.screenshot({ path: testInfo.outputPath("queue-desktop.png"), fullPage: true });
    await toolbar(page, "Up").click();
    await expect.poll(() => moves[0]).toEqual({ action: "before", ids: [2], anchorId: 1 });
    await expect(upNext(page).nth(0)).toContainText("Chapter 2");
    await row(page, 2).getByRole("checkbox").check();
    await row(page, 3).getByRole("checkbox").check();
    await toolbar(page, "Bottom").click();
    await expect.poll(() => moves[1]).toMatchObject({ action: "bottom", ids: [2, 3] });
    await expect(upNext(page).nth(0)).toContainText("Chapter 1");
    // Now 1 2 3: move 3 up to scramble, then sort the selection back.
    await row(page, 3).getByRole("checkbox").check();
    await toolbar(page, "Up").click();
    await expect(upNext(page).nth(1)).toContainText("Chapter 3");
    for (const id of [1, 2, 3]) await row(page, id).getByRole("checkbox").check();
    await page.screenshot({ path: testInfo.outputPath("queue-sort.png"), fullPage: true });
    await toolbar(page, "Sort by chapter").click();
    await expect.poll(() => moves.at(-1)).toMatchObject({ action: "sort" });
    await expect(upNext(page).nth(0)).toContainText("Chapter 1");
    await expect(upNext(page).nth(1)).toContainText("Chapter 2");
    await expect(upNext(page).nth(2)).toContainText("Chapter 3");
  });
}

test("phone: queue rows are cards and the page doesn't scroll sideways", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixture(page);
  await page.goto("/activity/downloads?group=flat");
  await expect(page.getByRole("listitem").filter({ hasText: /Chapter 1 ·/ })).toBeVisible();
  await page.getByRole("listitem").filter({ hasText: /Chapter 1 ·/ }).getByRole("checkbox").check();
  await page.screenshot({ path: testInfo.outputPath("queue-mobile.png"), fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("failed chapters come first with a retry, and grouping keeps the queue's order", async ({ page }) => {
  const { moves } = await fixture(page);
  await page.goto("/activity/downloads?group=series");
  await expect(page.getByRole("main").getByRole("heading", { level: 2 })).toHaveText(["Needs attention", "Now", "Up next"]);
  const failed = page.getByRole("region", { name: "Needs attention" });
  await failed.getByRole("button", { name: "Retry" }).click();
  await expect.poll(() => moves.at(-1)).toEqual({ action: "retry", ids: [10] });
  // 1 (A), 2 (B), 3 (A): runs of one title only, so the order stays true
  await expect(upNext(page)).toHaveCount(3);
});

test("a run of one title's chapters is one row that unfolds", async ({ page }, testInfo) => {
  await fixture(page, { large: true });
  await page.goto("/activity/downloads?group=series");
  await expect(upNext(page)).toHaveCount(1);
  await expect(upNext(page)).toContainText("Chapters 1 to 100");
  await page.screenshot({ path: testInfo.outputPath("queue-grouped.png") });
  await page.getByRole("button", { name: "Show chapters" }).click();
  await expect(upNext(page)).toHaveCount(101);
  await page.getByRole("checkbox", { name: "Select Demo Series A" }).check();
  await expect(page.getByText("100 selected")).toBeVisible();
});

test("the queue is searched and filtered by who asked", async ({ page }) => {
  const { requests } = await fixture(page);
  await page.goto("/activity/downloads?group=flat");
  await page.getByRole("searchbox", { name: "Search title or chapter" }).fill("3");
  await expect(upNext(page)).toHaveCount(1);
  await expect(upNext(page)).toContainText("Chapter 3");
  expect(requests.at(-1)?.searchParams.get("q")).toBe("3");
  await page.getByRole("combobox", { name: "Requested by" }).selectOption("Mika");
  await expect(page.getByText("Nothing matches these filters")).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(page.getByRole("searchbox")).toHaveValue("");
  await expect(upNext(page)).toHaveCount(3);
});
