import { expect, test, type Page } from "@playwright/test";

const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
const chapter = (id: number, seriesId: number, seriesTitle: string, releases: number) => ({
  id, seriesId, seriesTitle, number: String(id), numberSort: id, title: "", volume: "", state: "missing", releases,
  releaseDate: ago(id), firstSeenAt: ago(3), updatedAt: ago(1), monitored: true,
});
const all = [
  ...Array.from({ length: 6 }, (_, i) => chapter(i + 1, 1, "Paper Lanterns", i === 4 ? 0 : 2)),
  ...Array.from({ length: 3 }, (_, i) => chapter(i + 21, 2, "Harbour Nine", 1)),
];

async function mock(page: Page) {
  const commands: { name: string; body: { seriesId?: number; chapterIds?: number[] } }[] = [];
  const queries: URLSearchParams[] = [];
  await page.addInitScript(() => localStorage.setItem("mangarr:ui:anonymous:0", JSON.stringify({ locale: "en", mode: "editing" })));
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const q = url.searchParams;
    const one = Number(q.get("seriesId")) || 0;
    const above = Number(q.get("q")?.match(/chapter>(\d+)/)?.[1] ?? 0);
    const found = all.filter((c) => (!one || c.seriesId === one) && c.numberSort > above);
    if (path.endsWith("/auth/status")) return route.fulfill({ json: { authenticated: true, authDisabled: true, account: { kind: "anonymous", id: 0, permissions: ["admin"] } } });
    if (path.endsWith("/wanted/titles")) {
      const ids = [...new Set(found.map((c) => c.seriesId))];
      return route.fulfill({ json: ids.map((id) => ({ seriesId: id, title: found.find((c) => c.seriesId === id)!.seriesTitle, count: found.filter((c) => c.seriesId === id).length, noSource: found.filter((c) => c.seriesId === id && !c.releases).length })) });
    }
    if (path.endsWith("/wanted/keys")) return route.fulfill({ json: found.map((c) => ({ id: c.id, seriesId: c.seriesId })) });
    if (path.endsWith("/wanted/missing")) {
      queries.push(q);
      return route.fulfill({ json: { items: found, total: found.length, all: all.length, page: 1, pageSize: 100 } });
    }
    if (path.endsWith("/commands") && route.request().method() === "POST") {
      commands.push(route.request().postDataJSON());
      return route.fulfill({ json: { id: commands.length, name: "SearchMissing", status: "queued" } });
    }
    if (path.endsWith("/health")) return route.fulfill({ json: { checks: [] } });
    return route.fulfill({ json: [] });
  });
  return { commands, queries };
}

test("wanted has titles on the left and downloads a chapter, a title or everything", async ({ page }, info) => {
  const { commands } = await mock(page);
  await page.goto("/wanted");
  await expect(page.getByText("2 titles, 9 chapters")).toBeVisible();
  await expect(page.getByText("6 missing, 1 without a source")).toBeVisible();
  const row = (n: number) => page.getByRole("row").filter({ hasText: new RegExp(`Chapter ${n}(?!\\d)`) });
  await expect(row(5)).toContainText("No source has it");
  await page.screenshot({ path: info.outputPath("wanted.png") });
  await row(2).getByRole("button", { name: "Download" }).click();
  await expect.poll(() => commands.at(-1)).toMatchObject({ name: "SearchMissing", body: { seriesId: 1, chapterIds: [2] } });
  await page.getByRole("button", { name: "Download all" }).click();
  await expect.poll(() => commands.at(-1)).toMatchObject({ name: "SearchMissing", body: { seriesId: 1, chapterIds: [1, 2, 3, 4, 5, 6] } });
  await page.getByRole("button", { name: "Search for all" }).click();
  await expect.poll(() => commands.length).toBe(3);
  expect(commands[2].body?.seriesId).toBeUndefined();
});

test("a typed range is selected across titles and downloaded title by title", async ({ page }) => {
  const { commands } = await mock(page);
  await page.goto("/wanted?q=chapter>4");
  await expect(page.getByText("2 titles, 5 chapters")).toBeVisible();
  await page.getByRole("button", { name: /Select all 5/ }).click();
  await page.getByRole("toolbar").getByRole("button", { name: "Download" }).click();
  await expect.poll(() => commands.map((c) => [c.body.seriesId, c.body.chapterIds])).toEqual([[1, [5, 6]], [2, [21, 22, 23]]]);
});

test("wanted on a phone shows titles, then one title's chapters", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mock(page);
  await page.goto("/wanted");
  const title = page.getByRole("button", { name: /Harbour Nine/ });
  await expect(title).toBeVisible();
  await page.screenshot({ path: info.outputPath("titles.png") });
  await title.click();
  await expect(page.getByText("Chapter 21")).toBeVisible();
  await page.screenshot({ path: info.outputPath("chapters.png") });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
