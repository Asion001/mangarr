import { expect, test, type Page } from "@playwright/test";

const job = (id: number, more: object = {}) => ({
  id, kind: "reprocess", seriesId: 1, seriesTitle: "Steel Lantern", chapterId: id, chapter: String(id), numberSort: id, sourceName: "", scanlator: "", status: "queued", rank: id, priority: 0, place: id, profile: "Default",
  progress: 0, pagesDone: 0, pagesTotal: 24, attempt: 0, isUpgrade: true, error: "", highPriority: false,
  createdAt: "2026-09-20T00:00:00Z", updatedAt: "2026-09-20T00:00:00Z", notBefore: "2026-09-20T00:00:00Z", requestedBy: { kind: "auto", via: "auto" }, ...more,
});

async function fixture(page: Page) {
  await page.addInitScript(() => localStorage.setItem("mangarr:ui:anonymous:0", JSON.stringify({ locale: "en", mode: "editing" })));
  const live = { jobId: 1, stage: "upscale", done: 8, total: 24, rate: 0, eta: 0, bytesIn: 0, bytesOut: 0, started: "2026-09-20T00:00:00Z", paused: true };
  let jobs = [
    job(1, { status: "processing", live }),
    job(2, { kind: "compare", comparisonId: "0123456789abcdef", isUpgrade: false, highPriority: true, status: "processing", live: { ...live, jobId: 2, stage: "compare", done: 1, total: 3, paused: false } }),
    job(3), job(4, { highPriority: true, reading: true }),
  ];
  const calls: { action: string; ids: number[] }[] = [];
  const asked: string[] = [];
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const at = url.pathname;
    const json = (body: unknown) => route.fulfill({ json: body });
    if (at.endsWith("/auth/status")) return json({ authenticated: true, authDisabled: true, account: { kind: "anonymous", id: 0, permissions: ["admin"] } });
    if (at.endsWith("/queue/bulk")) {
      const call = route.request().postDataJSON();
      calls.push(call);
      jobs = jobs.map((j) => (call.ids.includes(j.id) ? { ...j, highPriority: call.action === "high", reading: false } : j));
      return json({ affected: call.ids.length });
    }
    if (at.endsWith("/queue/filters")) return json({ requesters: [], sources: [] });
    if (at.endsWith("/queue/keys")) return json(jobs.map((j) => ({ id: j.id, seriesId: 1 })));
    if (at.endsWith("/queue/titles")) return json([{ seriesId: 1, title: "Steel Lantern", count: 4, failed: 0, running: 2, paused: 0, waiting: 2, high: jobs.filter((j) => j.highPriority).length, place: 3, now: [] }]);
    if (at.endsWith("/queue")) {
      asked.push(url.searchParams.get("q") ?? "");
      return json({ revision: 1, page: 1, pageSize: 50, total: jobs.length, all: jobs.length, counts: {}, seriesTotals: {}, state: { paused: false, quiet: {} }, items: jobs });
    }
    if (at.endsWith("/health")) return json({ checks: [] });
    return json([]);
  });
  await page.goto("/activity/processing");
  return { calls, asked };
}
const row = (page: Page, chapter: number) => page.getByRole("row").filter({ has: page.getByRole("checkbox", { name: `Select Chapter ${chapter}`, exact: true }) });

test("the queue shows what goes first, what pauses for it, and changes it", async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { calls, asked } = await fixture(page);
  await expect(row(page, 1)).toContainText("paused for high priority work · 8/24");
  await expect(row(page, 2)).toContainText("High priority");
  await expect(row(page, 2)).toContainText("comparing models 1/3");
  await expect(row(page, 4)).toContainText("Being read");
  await expect(row(page, 3)).not.toContainText("priority");
  await page.screenshot({ path: info.outputPath("priority.png") });

  await row(page, 3).getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "High priority" }).click();
  await expect.poll(() => calls.at(-1)).toEqual({ action: "high", ids: [3] });
  await expect(row(page, 3)).toContainText("High priority");
  await row(page, 3).getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Normal priority" }).click();
  await expect.poll(() => calls.at(-1)).toEqual({ action: "normal", ids: [3] });

  await page.getByRole("combobox", { name: "Search" }).fill("priority=high");
  await expect.poll(() => asked.at(-1)).toContain("priority=high");

  await row(page, 2).getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Open comparison" }).click();
  await expect(page).toHaveURL(/compare-models\?run=0123456789abcdef/);
});

test("the queue shows priority on a phone", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixture(page);
  await expect(page.getByRole("main").getByText("Steel Lantern").first()).toBeVisible();
  await page.getByRole("main").getByText("Steel Lantern").first().click();
  await expect(page.getByText("Being read")).toBeVisible();
  await page.screenshot({ path: info.outputPath("priority-phone.png") });
});
