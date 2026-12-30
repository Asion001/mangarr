import { expect, test, type Page } from "@playwright/test";

const stats = { chapterCount: 98, monitoredCount: 4, fileCount: 4, missingCount: 0, cleanedCount: 0, sizeOnDisk: 1, spaceSaved: 0, lastChapter: 98, readCount: 2, inProgressCount: 0, newCount: 3 };
const title = (id: number, name: string, over: object, more: object = {}) => ({
  id, workId: id, title: name, sortTitle: name.toLowerCase(), status: "ongoing", monitored: true, monitorNew: "all", rootFolderId: 1, path: name, profileId: 1, language: "en",
  sourcePriorityMode: "inherit", readingDirection: "rtl", tags: [], metadata: {}, addOptions: { pending: false }, addedAt: "2026-09-01T00:00:00Z", updatedAt: "2026-09-01T00:00:00Z",
  coverUrl: "", following: false, editions: [{ id, language: "en", title: name, coverUrl: "" }], stats: { ...stats, ...over }, ...more,
});
const items = [
  title(1, "Steel Lantern", {}),
  title(2, "Glass Garden", { chapterCount: 30, fileCount: 30, readCount: 30, newCount: 0 }),
  title(3, "Paper Cranes", { chapterCount: 22, fileCount: 0, readCount: 0, newCount: 0 }, { monitored: false }),
];

async function library(page: Page, mode: "reading" | "editing", languages: string[]) {
  await page.addInitScript((m) => localStorage.setItem("mangarr:ui:anonymous:0", JSON.stringify({ locale: "en", mode: m })), mode);
  await page.route("**/api/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/auth/status")) return route.fulfill({ json: { authenticated: true, authDisabled: true, account: { kind: "anonymous", id: 0, permissions: ["admin"] } } });
    if (path.endsWith("/series/search")) return route.fulfill({ json: { page: 1, pageSize: 36, total: 3, totalSize: 3, languages, genres: [], genreCounts: {}, items } });
    if (path.endsWith("/reading/shelf")) return route.fulfill({ json: { items: [] } });
    if (path.endsWith("/health")) return route.fulfill({ json: { checks: [] } });
    return route.fulfill({ json: [] });
  });
  await page.goto("/");
}
const card = (page: Page, name: string) => page.getByRole("link", { name: new RegExp(name) });

test("while reading, a card's bar and line are your reading", async ({ page }) => {
  await library(page, "reading", ["en"]);
  await expect(card(page, "Steel Lantern")).toContainText("2 of 98 read");
  await expect(card(page, "Steel Lantern")).toContainText("3 new");
  await expect(card(page, "Glass Garden")).toContainText("All 30 read");
  await expect(card(page, "Glass Garden")).not.toContainText("new");
  await expect(card(page, "Paper Cranes")).toContainText("22 chapters");
  await expect(card(page, "Paper Cranes")).not.toContainText("Not monitored");
  // one language in the library needs no label on every card
  await expect(card(page, "Steel Lantern")).not.toContainText("English");
});

test("while managing, a card's bar and line are what is downloaded, out of every chapter", async ({ page }) => {
  await library(page, "editing", ["en", "uk"]);
  // 4 monitored chapters are all here, but the title has 98
  await expect(card(page, "Steel Lantern")).toContainText("4 of 98 downloaded");
  await expect(card(page, "Steel Lantern")).not.toContainText("new");
  await expect(card(page, "Steel Lantern")).toContainText("English");
  await expect(card(page, "Glass Garden")).toContainText("All 30 downloaded");
  await expect(card(page, "Paper Cranes")).toContainText("Not monitored");
});

test("Sources on a title is one line until it is opened", async ({ page }) => {
  const link = (id: number, sourceName: string, consecutiveFailures: number) => ({
    id, seriesId: 1, moduleId: 1, sourceId: String(id), sourceName, mangaUrl: "/m", title: "Steel Lantern", lang: "en", enabled: true, priority: id, effectivePriority: id,
    consecutiveFailures, lastCheckedAt: new Date(Date.now() - 7_200_000).toISOString(), lastSuccessAt: "2026-09-01T00:00:00Z", nextCheckAt: new Date(Date.now() + 7_200_000).toISOString(),
  });
  await library(page, "editing", ["en"]);
  await page.route("**/api/v1/series/1", (route) => route.fulfill({ json: title(1, "Steel Lantern", {}, { sources: [link(1, "Lantern Scans", 0), link(2, "Harbor Manga", 4)] }) }));
  await page.goto("/series/1");
  const line = page.getByRole("button", { name: /^Sources/ });
  await expect(line).toContainText("Lantern Scans first, then 1 more");
  await expect(line).toContainText("1 not working");
  await expect(line).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByText("Harbor Manga", { exact: true })).toHaveCount(0);
  await line.click();
  await expect(page.getByText("Harbor Manga", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Add source" })).toBeVisible();
  await page.getByRole("button", { name: /^Sources/ }).click();
  await expect(page.getByText("Harbor Manga", { exact: true })).toHaveCount(0);
});
