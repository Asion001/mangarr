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

type Call = { method: string; path: string; body?: { recycledId?: number; pageIndexes?: number[]; compare?: { target: number }; upscale?: { model: string } } };

/** A server whose worker needs `polls` questions before a model is done. */
async function mock(page: Page, polls: number) {
  const calls: Call[] = [];
  const asked: Record<string, number> = {};
  await page.addInitScript(() => localStorage.setItem("mangarr:ui:anonymous:0", JSON.stringify({ locale: "en", mode: "editing" })));
  await page.route("**/api/v1/**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
    if (path.endsWith("/auth/status")) return json({ authenticated: true, authDisabled: true, account: { kind: "anonymous", id: 0, permissions: ["admin"] } });
    if (path.includes("/processing/preview")) {
      if (!path.endsWith("/original") && !path.endsWith("/encoded")) calls.push({ method: req.method(), path, body: req.postDataJSON() ?? undefined });
      if (req.method() === "POST") return json({ token: req.postDataJSON().upscale.model, running: true, pages: [] });
      if (req.method() === "DELETE") return route.fulfill({ status: 204 });
      if (path.endsWith("/original") || path.endsWith("/encoded")) return route.fulfill({ contentType: "image/svg+xml", body: picture(path.endsWith("/original") ? "#999" : "#111") });
      const token = path.split("/").pop()!;
      asked[token] = (asked[token] ?? 0) + 1;
      if (asked[token] <= polls) return json({ token, running: true, pages: [] });
      if (token === "new-model") return json({ token, running: false, error: "the worker went away", pages: [] });
      return json({ token, running: false, busy: true, upscaleSeconds: 0.9, pages: [0, 1, 2].map((index) => ({ index, width: 800, height: 1150, resultWidth: 1600, resultHeight: 2300, upscaled: true })) });
    }
    if (path.includes("/pages/") || path.includes("/cover")) return route.fulfill({ contentType: "image/svg+xml", body: picture("#444") });
    if (path.endsWith("/recycle-bin/11")) return json(item);
    if (path.endsWith("/recycle-bin")) return json({ items: [item], groups: [{ seriesId: 3, seriesTitle: "Tower of Ash", count: 1, size: 1, current: 0, newest: item.recycledAt, oldest: item.recycledAt, purgeAt: item.purgeAt }], reasons: {}, total: 1, all: 1, size: 1, page: 1, pageSize: 50, retentionDays: 7 });
    if (path.endsWith("/upscalers/models")) return json(catalog);
    if (path.endsWith("/profiles/1")) {
      calls.push({ method: req.method(), path, body: req.postDataJSON().config });
      return json(req.postDataJSON());
    }
    if (path.endsWith("/profiles")) return json([profile]);
    if (path.endsWith("/health")) return json({ checks: [] });
    if (path.endsWith("/reading/shelf")) return json({ items: [] });
    return json([]);
  });
  return calls;
}

for (const width of [1280, 390]) {
  test(`compares models on a recycled file at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    const calls = await mock(page, 1);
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

    await expect(page.getByText("the worker went away")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText("2× · 0.3 s a page")).toHaveCount(2);
    await expect(page.getByText("Left: waifu2x CUnet. Right: Real-CUGAN.")).toBeVisible();
    await expect(page.getByText("An upscaler was also processing chapters")).toBeVisible();
    const posts = calls.filter((c) => c.method === "POST");
    expect(posts.map((c) => c.body?.upscale?.model)).toEqual(["waifu2x-cunet", "realcugan", "new-model"]);
    expect(posts[0].body).toMatchObject({ recycledId: 11, pageIndexes: [1, 2, 12], compare: { target: 5 } });

    await page.getByRole("button", { name: "Page 13" }).click();
    await page.getByRole("button", { name: "Show Original on the left" }).click();
    await expect(page.getByText("Left: Original. Right: Real-CUGAN.")).toBeVisible();
    await page.getByRole("button", { name: "Show waifu2x CUnet on the right" }).click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`compare-${width}.png`), fullPage: true });

    await page.getByRole("button", { name: "For black & white" }).click();
    await expect.poll(() => calls.find((c) => c.method === "PUT")?.body?.upscale?.model).toBe("waifu2x-cunet");
  });
}

test("stopping a comparison stops it on the server", async ({ page }) => {
  const calls = await mock(page, 1000);
  await page.goto("/system/compare-models?recycled=11");
  await page.getByRole("button", { name: /^Run/ }).click();
  await expect(page.getByText("Running, or waiting for a busy worker…")).toBeVisible();
  await expect.poll(() => calls.some((c) => c.method === "GET")).toBe(true);
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect.poll(() => calls.filter((c) => c.method === "DELETE").map((c) => c.path)).toEqual(["/api/v1/processing/preview/realcugan"]);
  await expect(page.getByText("Stopped")).toHaveCount(2);
});

test("a recycled file opens in the comparison", async ({ page }) => {
  await mock(page, 0);
  await page.goto("/system/recycle-bin");
  await page.getByRole("row").filter({ hasText: "Ch. 44" }).getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Compare versions" }).click();
  await page.getByRole("dialog").getByRole("link", { name: "Test models on this" }).click();
  await expect(page).toHaveURL(/\/system\/compare-models\?recycled=11$/);
  await expect(page.getByRole("button", { name: "File in the recycle bin" })).toContainText("Tower of Ash");
});
