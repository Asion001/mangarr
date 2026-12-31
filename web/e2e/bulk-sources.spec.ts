import { expect, test } from "@playwright/test";

const titles = ["Moonlight", "Sunrise", "Starfall"];
const series = titles.map((title, i) => ({
  id: i + 1, title, sortTitle: title.toLowerCase(), status: "ongoing", monitored: true, monitorNew: "all", rootFolderId: 1, path: title, profileId: 1, language: "en", sourcePriorityMode: "inherit", readingDirection: "rtl", tags: [], metadata: {}, addOptions: { pending: false }, addedAt: "2026-09-17T00:00:00Z", updatedAt: "2026-09-17T00:00:00Z", coverUrl: "", following: false,
  stats: { chapterCount: 10, monitoredCount: 10, fileCount: 10, missingCount: 0, cleanedCount: 0, sizeOnDisk: 1234, spaceSaved: 0, lastChapter: 10, readCount: 0, inProgressCount: 0 },
}));
const results = [
  { seriesId: 1, title: "Moonlight", match: "Moonlight", score: 1, url: "/m/1", done: "added" },
  { seriesId: 2, title: "Sunrise", match: "Sunrise Days", score: 0.75, url: "/m/2", done: "added" },
  { seriesId: 3, title: "Starfall", done: "skipped", reason: "already linked" },
];

for (const width of [1280, 390]) {
  test(`reviews a catalog change for many titles at ${width}px`, async ({ page }, info) => {
    const applied: any[] = [];
    await page.addInitScript(() => localStorage.setItem("mangarr:ui:anonymous:0", JSON.stringify({ locale: "en", mode: "editing" })));
    await page.route("**/api/v1/**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      const json = (body: unknown) => route.fulfill({ json: body });
      if (path.endsWith("/auth/status")) return json({ authenticated: true, authDisabled: true, account: { kind: "anonymous", id: 0, permissions: ["admin"] } });
      if (path.endsWith("/rootfolders")) return json([{ id: 1, name: "en", path: "/manga/en", languages: ["en"], languageFolders: false }]);
      if (path.endsWith("/reading/shelf")) return json({ items: [] });
      if (path.endsWith("/series/search")) return json({ page: 1, pageSize: 36, total: 3, totalSize: 3702, languages: ["en"], genres: [], genreCounts: {}, items: series });
      if (path.endsWith("/sources/bulk")) {
        const body = route.request().postDataJSON();
        if (!body.dryRun) applied.push(body);
        return json({ results: body.dryRun ? results : [] });
      }
      if (path.endsWith("/catalogs")) return json({ generation: 1, items: [{ moduleId: 3, id: "8010", name: "Harbor", displayName: "Harbor Manga", lang: "en", enabled: true, priority: 1 }] });
      return json([]);
    });
    await page.goto("/");
    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Select", exact: true }).click();
    for (const title of titles) await page.getByRole("checkbox", { name: new RegExp(title) }).click();
    await page.getByRole("toolbar", { name: "Selection" }).getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "Sources…" }).click();
    const dialog = page.getByRole("dialog", { name: "Change sources for 3 series" });
    await expect(dialog).toBeVisible();
    await page.setViewportSize({ width, height: 850 });
    await dialog.getByRole("radio", { name: /Harbor Manga/ }).click();
    const row = dialog.locator("[data-row]").filter({ hasText: "Sunrise Days" });
    await expect(row).toContainText("75%");
    // a match this unsure is left out until it is ticked
    await expect(dialog.getByRole("button", { name: "Apply to 1 series" })).toBeVisible();
    await page.screenshot({ path: info.outputPath("review.png") });
    if (width > 700) await dialog.getByRole("checkbox", { name: "Include Sunrise" }).check();
    else {
      await row.click();
      await page.getByRole("dialog", { name: "Sunrise" }).getByRole("button", { name: "Include" }).click();
      await expect(row).toContainText("included");
    }
    await dialog.getByRole("button", { name: "Apply to 2 series" }).click();
    await expect.poll(() => applied[0]?.seriesIds).toEqual([1, 2]);
  });
}
