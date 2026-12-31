import { expect, test, type Page } from "@playwright/test";

const file = (pages: number, extra: Record<string, unknown> = {}) => ({
  id: 7, chapterId: 44, seriesId: 3, relativePath: "Tower of Ash Ch.0044.cbz", size: 39_700_000, pageCount: pages, avgWidth: 800, format: "jpeg",
  sha256: "x", sizeBefore: 0, sizeOriginal: 0, sourceName: "MangaDex", scanlator: "Ashen Scans", upscaled: false, upscaleModel: "",
  processAttempts: 0, importedAt: "2026-09-02T10:00:00Z", ...extra,
});

const item = {
  id: 11, seriesId: 3, chapterId: 44, chapterFileId: 7, kind: "file", reason: "reprocessed", jobId: 90, jobKind: "reprocess", profileName: "Webtoon HD",
  processParams: "", seriesTitle: "Tower of Ash", originalRelativePath: "Tower of Ash Ch.0044.cbz", recycledPath: "Tower of Ash/20260926-140211.000000000-Tower of Ash Ch.0044.cbz",
  size: 39_700_000, pageCount: 14, sha256: "abc", sourceName: "MangaDex", scanlator: "Ashen Scans", recycledAt: "2026-09-26T14:02:11Z",
  chapter: "44", file: file(14), current: file(41, { upscaled: true, upscaleModel: "realcugan", format: "avif" }), purgeAt: "2099-10-03T14:02:11Z", countChanged: true,
};

const other = { ...item, id: 12, seriesId: 5, chapterId: 9, chapter: "7", seriesTitle: "Paper Cranes at Dusk", reason: "upgraded", current: undefined, countChanged: false, purgeAt: new Date(Date.now() + 86_400_000).toISOString() };

async function fixture(page: Page) {
  await page.addInitScript(() => localStorage.setItem("mangarr:ui:anonymous:0", JSON.stringify({ locale: "en", mode: "editing" })));
  const calls: { method: string; path: string; body?: unknown }[] = [];
  await page.route("**/api/v1/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    const json = (body: unknown) => route.fulfill({ json: body });
    if (path.endsWith("/auth/status")) return json({ authenticated: true, authDisabled: true, account: { kind: "anonymous", id: 0, permissions: ["admin"] } });
    const all = [item, other].filter((r) => (!url.searchParams.get("q")?.includes("why=upgraded") || r.reason === "upgraded") && (!url.searchParams.has("title") || r.seriesTitle === url.searchParams.get("title")));
    if (path.endsWith("/recycle-bin/keys")) return json(all.map(({ id, seriesId, seriesTitle }) => ({ id, seriesId, seriesTitle })));
    if (path.endsWith("/recycle-bin") && req.method() === "GET") {
      const ids = url.searchParams.getAll("ids");
      const items = all.filter((r) => !ids.length || ids.includes(String(r.id)));
      return json({ items: items.slice(0, Number(url.searchParams.get("pageSize"))), groups: items.map((r) => ({ seriesId: r.seriesId, seriesTitle: r.seriesTitle, count: 1, current: r.current ? 1 : 0, size: r.size, newest: r.recycledAt, oldest: r.recycledAt, purgeAt: r.purgeAt })), reasons: {}, total: items.length, all: 2, size: item.size, page: 1, pageSize: 50, retentionDays: 7, retentionLocked: false });
    }
    if (path.includes("/recycle-bin") && !path.includes("/pages/") && !path.endsWith("/download")) {
      calls.push({ method: req.method(), path, body: req.postDataJSON() });
      return json([{ id: 11, seriesId: 3 }]);
    }
    if (path.endsWith("/settings/media")) {
      if (req.method() === "PUT") calls.push({ method: "PUT", path, body: req.postDataJSON() });
      return json({ recycleBinDays: 7, recycleBinPath: "" });
    }
    if (path.includes("/cover") || path.includes("/pages/")) return route.fulfill({ status: 404 });
    if (path.endsWith("/health")) return json({ checks: [] });
    return json([]);
  });
  await page.goto("/system/recycle-bin");
  return calls;
}

test("the recycle bin lists titles, compares, restores and downloads", async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const calls = await fixture(page);
  await expect(page.getByText("2 titles, 2 files")).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Titles" })).toContainText("38 MB, next purge in 24 hours");
  const row = page.getByRole("row").filter({ hasText: "Ch. 44" });
  await expect(row).toContainText(/Reprocessed.*14 pages, now 41.*page count changed.*38 MB/);
  await page.screenshot({ path: info.outputPath("recycle.png") });

  // a title's old and new files, under the list's search
  await expect(page.getByRole("link", { name: "Old files" })).toHaveAttribute("href", /\/recycle-bin\/download\?version=recycled&series=3&title=Tower\+of\+Ash$/);
  await expect(page.getByRole("link", { name: "New files" })).toHaveAttribute("href", /\?version=current&series=3&title=Tower\+of\+Ash$/);

  await row.getByRole("button", { name: "Ch. 44" }).click();
  const drawer = page.getByRole("dialog");
  await expect(drawer).toContainText("Compare versions");
  await expect(drawer).toContainText("Page count changed from 14 to 41");
  await expect(drawer.getByRole("link", { name: "Open in reader" }).first()).toHaveAttribute("href", "/recycle-bin/11/read");
  await expect(drawer.getByRole("link", { name: "Download the old file" })).toHaveAttribute("href", /\?version=recycled&ids=11$/);
  await drawer.getByRole("button", { name: "Restore this version" }).click();
  await expect.poll(() => calls.at(-1)?.body).toEqual({ ids: [11] });
  await expect(drawer).toBeHidden();
  await row.getByRole("button", { name: "Restore", exact: true }).click();
  await expect.poll(() => calls.length).toBe(2);

  // the whole bin, whatever title is open
  await page.getByRole("combobox", { name: "Search" }).fill("size>1mb");
  await page.getByRole("button", { name: "Select all 2" }).click();
  await page.getByRole("button", { name: "Download", exact: true }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: "Old and new files" }).click();
  expect((await download).url()).toMatch(/\/recycle-bin\/download\?version=both&ids=11%2C12$/);
  await page.getByRole("button", { name: "Reprocess…" }).click();
  await expect(page.getByRole("dialog")).toContainText("Reprocess 2 chapters");
  await page.screenshot({ path: info.outputPath("recycle-reprocess.png") });
});

test("the bin's own settings wait behind the dots", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const calls = await fixture(page);
  const dots = page.getByRole("main").getByRole("button", { name: "More actions" }).first();
  await dots.click();
  await page.getByRole("menuitem", { name: "Keep files for…" }).click();
  await expect(page.getByRole("dialog").getByRole("combobox")).toHaveValue("7");
  await page.getByRole("dialog").getByRole("combobox").selectOption("30");
  await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
  await expect.poll(() => calls.at(-1)?.body).toMatchObject({ recycleBinDays: 30 });
  await dots.click();
  await page.getByRole("menuitem", { name: "Empty recycle bin" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Empty recycle bin" }).click();
  await expect.poll(() => calls.at(-1)?.method).toBe("DELETE");
});

test("on a phone the bin opens on its titles", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const calls = await fixture(page);
  const main = page.getByRole("main");
  await page.screenshot({ path: info.outputPath("recycle-phone-titles.png") });
  await main.getByRole("button", { name: /Tower of Ash/ }).click();
  await page.screenshot({ path: info.outputPath("recycle-phone.png") });
  await main.getByRole("button", { name: "More actions: Ch. 44" }).click();
  await page.screenshot({ path: info.outputPath("recycle-phone-chapter.png") });
  await page.getByRole("dialog").getByRole("button", { name: "Restore" }).click();
  await expect.poll(() => calls.at(-1)?.body).toEqual({ ids: [11] });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
