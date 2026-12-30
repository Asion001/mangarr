import { expect, test, type Page } from "@playwright/test";

const file = { id: 7, chapterId: 44, seriesId: 3, relativePath: "Tower of Ash Ch.0044.cbz", size: 1, pageCount: 14, avgWidth: 800, format: "jpeg", sha256: "x", upscaled: false, upscaleModel: "", importedAt: "2026-09-02T10:00:00Z" };
const item = { id: 11, seriesId: 3, chapterId: 44, chapterFileId: 7, kind: "file", reason: "reprocessed", seriesTitle: "Tower of Ash", originalRelativePath: "Tower of Ash Ch.0044.cbz", recycledPath: "Tower of Ash/Tower of Ash Ch.0044.cbz", size: 1, pageCount: 14, recycledAt: "2026-09-26T14:02:11Z", chapter: "44", file, purgeAt: "2099-10-03T14:02:11Z" };
const upscale = { enabled: true, upscalerId: 0, minWidth: 1400, maxWidth: 2048, model: "realcugan", colorModel: "", noise: 1, format: "source", quality: 90 };
const profile = { id: 1, name: "Default", isDefault: true, config: { upscale } };
const gpu = [{ name: "GPU box", available: true }];
const catalog = {
  models: [
    { name: "waifu2x-cunet", description: "Keeps screentone", scales: [2], sources: gpu },
    { name: "realcugan", description: "Sharp lines", scales: [2], sources: gpu },
    { name: "new-model", description: "On trial", scales: [2], test: true, sources: gpu },
  ],
  sources: [{ name: "GPU box", target: 5, available: true, devices: ["GPU"] }],
};
const picture = (color: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 1150"><rect width="800" height="1150" fill="#fff"/><g fill="none" stroke="${color}" stroke-width="12"><rect x="40" y="40" width="720" height="500"/><rect x="40" y="580" width="340" height="530"/><rect x="420" y="580" width="340" height="530"/><circle cx="400" cy="290" r="150"/></g></svg>`;

type Body = { recycledId?: number; pages?: number[]; models?: string[]; target?: number; upscale?: { model: string } };
type Call = { method: string; path: string; body?: Body };
type Result = { model: string; state: string; error?: string; seconds: number; busy: boolean; pages: { width: number; height: number }[] };

/** The server's side of comparisons: `finish` completes the running one. */
class Server {
  calls: Call[] = [];
  comparisons: { id: string; createdAt: string; running: boolean; seriesTitle: string; chapter: string; target: number; noise: number; pages: unknown[]; results: Result[] }[] = [];
  start(body: Body) {
    const c = {
      id: `c${this.comparisons.length + 1}`, createdAt: "2026-12-30T12:00:00Z", running: true, seriesTitle: "Tower of Ash", chapter: "44", target: body.target ?? 0, noise: 1,
      pages: body.pages!.map((index) => ({ index, width: 800, height: 1150, format: "jpeg" })),
      results: body.models!.map((model, i) => ({ model, state: i ? "waiting" : "running", seconds: 0, busy: false, pages: [] as Result["pages"] })),
    };
    this.comparisons.unshift(c);
    return c;
  }
  finish() {
    const c = this.comparisons[0];
    c.running = false;
    c.results = c.results.map((r) => (r.model === "new-model" ? { ...r, state: "failed", error: "the worker went away" } : { ...r, state: "done", seconds: 0.9, busy: true, pages: c.pages.map(() => ({ width: 1600, height: 2300 })) }));
  }
}

async function mock(page: Page, server = new Server()) {
  await page.addInitScript(() => localStorage.setItem("mangarr:ui:anonymous:0", JSON.stringify({ locale: "en", mode: "editing" })));
  await page.route("**/api/v1/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
    if (path.endsWith("/auth/status")) return json({ authenticated: true, authDisabled: true, account: { kind: "anonymous", id: 0, permissions: ["admin"] } });
    if (path.includes("/comparisons")) {
      if (path.includes("/pages/")) return route.fulfill({ contentType: "image/svg+xml", body: picture(url.searchParams.get("model") ? "#111" : "#999") });
      if (req.method() !== "GET") server.calls.push({ method: req.method(), path, body: req.postDataJSON() ?? undefined });
      if (path.endsWith("/stop")) {
        const c = server.comparisons[0];
        c.running = false;
        c.results = c.results.map((r) => ({ ...r, state: "stopped" }));
        return route.fulfill({ status: 204 });
      }
      if (req.method() === "DELETE") {
        server.comparisons = server.comparisons.filter((c) => !path.endsWith(`/${c.id}`));
        return route.fulfill({ status: 204 });
      }
      return json(req.method() === "POST" ? server.start(req.postDataJSON()) : server.comparisons);
    }
    if (path.includes("/pages/") || path.includes("/cover")) return route.fulfill({ contentType: "image/svg+xml", body: picture("#444") });
    if (path.endsWith("/recycle-bin/11")) return json(item);
    if (path.endsWith("/recycle-bin")) return json({ items: [item], groups: [{ seriesId: 3, seriesTitle: "Tower of Ash", count: 1, size: 1, current: 0, newest: item.recycledAt, oldest: item.recycledAt, purgeAt: item.purgeAt }], reasons: {}, total: 1, all: 1, size: 1, page: 1, pageSize: 50, retentionDays: 7 });
    if (path.endsWith("/upscalers/models")) return json(catalog);
    if (path.endsWith("/profiles/1")) {
      server.calls.push({ method: req.method(), path, body: req.postDataJSON().config });
      return json(req.postDataJSON());
    }
    if (path.endsWith("/profiles")) return json([profile]);
    if (path.endsWith("/health")) return json({ checks: [] });
    if (path.endsWith("/reading/shelf")) return json({ items: [] });
    return json([]);
  });
  return server;
}

for (const width of [1280, 390]) {
  test(`compares models on a recycled file at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    const server = await mock(page);
    await page.goto("/system/compare-models?recycled=11");

    await expect(page.getByRole("button", { name: "File in the recycle bin" })).toContainText("Tower of Ash · Ch. 44");
    // the model in use and the one on trial are ticked
    await expect(page.getByRole("button", { name: "Real-CUGAN" })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("button", { name: "new-model" })).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: "waifu2x CUnet" }).click();
    // this server does no upscaling of its own, so only the worker is offered
    await expect(page.getByLabel("Run on").locator("option")).toHaveText(["Best available", "GPU box"]);
    await page.getByLabel("Run on").selectOption({ label: "GPU box" });

    await page.getByRole("button", { name: "Choose pages" }).click();
    const pages = page.getByRole("dialog");
    await pages.getByRole("button", { name: "Page 3", exact: true }).click();
    await pages.getByRole("button", { name: "Page 8", exact: true }).click();
    await pages.getByRole("button", { name: "Use 3 pages" }).click();
    await page.getByRole("button", { name: /^Run/ }).click();
    await expect(page.getByText("0 of 3 models finished. You can leave this page")).toBeVisible();
    // another can be queued meanwhile
    await expect(page.getByRole("button", { name: /^Run/ })).toBeEnabled();
    expect(server.calls.map((c) => c.body)).toEqual([{ recycledId: 11, pages: [1, 2, 12], models: ["waifu2x-cunet", "realcugan", "new-model"], noise: 1, target: 5 }]);
    await page.screenshot({ path: testInfo.outputPath(`running-${width}.png`), fullPage: true });

    // it goes on while the page is closed, and shows on coming back
    await page.goto("/system/recycle-bin");
    server.finish();
    await page.goto("/system/compare-models");
    await expect(page.getByRole("heading", { name: "Tower of Ash · Ch. 44" })).toBeVisible();
    await expect(page.getByText("the worker went away")).toBeVisible();
    await expect(page.getByText("2× · 0.3 s a page")).toHaveCount(2);
    await expect(page.getByText("Left: waifu2x CUnet. Right: Real-CUGAN.")).toBeVisible();
    await expect(page.getByText("An upscaler was also processing chapters")).toBeVisible();

    await page.getByRole("button", { name: "Page 13" }).click();
    await page.getByRole("button", { name: "Show Original on the left" }).click();
    await expect(page.getByText("Left: Original. Right: Real-CUGAN.")).toBeVisible();
    await page.getByRole("button", { name: "Show waifu2x CUnet on the right" }).click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`compare-${width}.png`), fullPage: true, animations: "disabled" });

    await page.getByRole("button", { name: "For black & white" }).click();
    await expect.poll(() => server.calls.find((c) => c.method === "PUT")?.body?.upscale?.model).toBe("waifu2x-cunet");
  });
}

test("a running comparison follows its progress and can be stopped", async ({ page }) => {
  const server = await mock(page);
  server.start({ pages: [1], models: ["realcugan", "waifu2x-cunet"] });
  server.comparisons[0].results[0].state = "offline";
  await page.goto("/system/compare-models");
  await expect(page.getByText("Waiting for the upscaler to come online")).toBeVisible();
  server.comparisons[0].results[0].state = "running";
  await expect(page.getByText("Running, or waiting for a busy worker…")).toBeVisible();
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  // both models, and the comparison in the list
  await expect(page.getByText("Stopped")).toHaveCount(3);
  expect(server.calls.map((c) => c.path)).toEqual(["/api/v1/comparisons/c1/stop"]);
});

test("a recycled file opens in the comparison", async ({ page }) => {
  await mock(page);
  await page.goto("/system/recycle-bin");
  await page.getByRole("row").filter({ hasText: "Ch. 44" }).getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Compare versions" }).click();
  await page.getByRole("dialog").getByRole("link", { name: "Test models on this" }).click();
  await expect(page).toHaveURL(/\/system\/compare-models\?recycled=11$/);
  await expect(page.getByRole("button", { name: "File in the recycle bin" })).toContainText("Tower of Ash");
});

for (const width of [1280, 390]) {
  test(`past comparisons open again and can be removed at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    const server = await mock(page);
    const add = (seriesTitle: string, chapter: string, models: string[], createdAt: string) => Object.assign(server.start({ pages: [1, 5], models, target: 5 }), { seriesTitle, chapter, createdAt });
    add("Paper Lanterns", "3", ["realcugan", "waifu2x-cunet"], "2026-12-28T18:20:00Z");
    server.finish();
    add("Tower of Ash", "12", ["realcugan", "new-model"], "2026-12-29T09:05:00Z");
    server.finish();
    add("Tower of Ash", "44", ["realcugan", "waifu2x-cunet"], "2026-12-30T12:10:00Z");
    server.finish();
    add("Night Ferry", "7", ["realcugan", "waifu2x-cunet"], "2026-12-30T12:40:00Z");
    add("Night Ferry", "8", ["realcugan"], "2026-12-30T12:45:00Z").results[0].state = "waiting";
    await page.goto("/system/compare-models");

    // the one that runs is open, not the one queued after it
    await expect(page.getByRole("heading", { name: "Night Ferry · Ch. 7" })).toBeVisible();
    const list = page.locator("section").filter({ has: page.getByRole("heading", { name: "Your comparisons" }) });
    await expect(list.getByText(/Queued/)).toBeVisible();
    await expect(list.getByText(/0 of 2 done/)).toBeVisible();
    await expect(list.getByText("Paper Lanterns · Ch. 3")).toHaveCount(0);
    await list.getByRole("button", { name: "Show all 5" }).click();
    await expect(list.getByText(/1 failed/)).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`past-${width}.png`), fullPage: true, animations: "disabled" });

    if (width > 1000) await list.getByRole("button", { name: "Paper Lanterns · Ch. 3" }).click();
    else {
      await list.getByText("Paper Lanterns · Ch. 3").click();
      await page.getByRole("dialog").getByRole("button", { name: "Open" }).click();
    }
    await expect(page.getByRole("heading", { name: "Paper Lanterns · Ch. 3" })).toBeInViewport();
    await expect(page).toHaveURL(/run=c1/);

    if (width > 1000) {
      // a menu closes on scroll, so let the one to the results end
      await page.evaluate(() => new Promise<void>((done) => {
        let last = -1;
        const id = setInterval(() => (last === scrollY ? (clearInterval(id), done()) : (last = scrollY)), 150);
      }));
      await list.getByRole("row").filter({ hasText: "Tower of Ash · Ch. 12" }).getByRole("button", { name: "More actions" }).click();
      await page.getByRole("menuitem", { name: "Remove" }).click();
      await expect(list.getByText("Tower of Ash · Ch. 12")).toHaveCount(0);
      expect(server.calls).toEqual([{ method: "DELETE", path: "/api/v1/comparisons/c2", body: undefined }]);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
}
