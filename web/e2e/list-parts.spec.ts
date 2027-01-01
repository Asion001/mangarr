import { expect, test, type Page } from "@playwright/test";

// The parts every list shares, tried on the blocklist.
const titles = ["Steel Lantern", "Glass Garden", "Paper Cranes"];
const rows = Array.from({ length: 120 }, (_, i) => ({
  id: i + 1, seriesId: (i % 3) + 1, seriesTitle: titles[i % 3], sourceName: i % 2 ? "Lantern Scans" : "Harbor Manga", scanlator: i % 5 ? "Tide Team" : "",
  reason: i === 0 ? "too few pages" : "The source answered 503", createdAt: new Date(Date.now() - i * 3_600_000).toISOString(),
}));

async function open(page: Page, list = rows) {
  const removed: number[] = [];
  await page.addInitScript(() => localStorage.setItem("mangarr:ui:anonymous:0", localStorage.getItem("mangarr:ui:anonymous:0") ?? JSON.stringify({ locale: "en", mode: "editing" })));
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/auth/status")) return route.fulfill({ json: { authenticated: true, authDisabled: true, account: { kind: "anonymous", id: 0, permissions: ["admin"] } } });
    if (route.request().method() === "DELETE") {
      removed.push(Number(path.split("/").at(-1)));
      return route.fulfill({ status: 204 });
    }
    if (path.endsWith("/blocklist")) return route.fulfill({ json: list.filter((r) => !removed.includes(r.id)) });
    if (path.endsWith("/health")) return route.fulfill({ json: { checks: [] } });
    return route.fulfill({ json: [] });
  });
  await page.goto("/activity/blocklist");
  return removed;
}
const main = (page: Page) => page.getByRole("main");
const search = (page: Page) => page.getByRole("combobox", { name: "Search" });

test("typed filters, the panel and select all work on the same rows", async ({ page }, info) => {
  const removed = await open(page);
  await expect(page.getByRole("row")).toHaveCount(51);
  await search(page).fill("sour");
  await page.getByRole("option", { name: /source=/ }).click();
  await page.getByRole("option", { name: /lantern scans/i }).click();
  await expect(search(page)).toHaveValue('source="Lantern Scans" ');
  await expect(main(page).getByRole("status")).toHaveText("60 of 120 releases");
  await main(page).getByRole("button", { name: "Filters" }).click();
  const panel = page.getByRole("complementary", { name: "Filters" });
  await expect(panel.getByRole("button", { name: "Lantern Scans", exact: true })).toHaveAttribute("aria-pressed", "true");
  await panel.getByRole("button", { name: /^Title/ }).click();
  await panel.getByRole("textbox", { name: "Title" }).fill("glass");
  await expect(search(page)).toHaveValue('source="Lantern Scans" title=glass');
  await expect(main(page).getByRole("status")).toHaveText("20 of 120 releases");
  await page.screenshot({ path: info.outputPath("panel.png") });
  await page.getByRole("button", { name: "Select all 20" }).click();
  await expect(page.getByRole("toolbar", { name: "Selection" })).toContainText("20 selected");
  await page.screenshot({ path: info.outputPath("selected.png") });
  await page.getByRole("toolbar").getByRole("button", { name: "Remove from blocklist" }).click();
  await expect.poll(() => removed.length).toBe(20);
  await expect(page.getByRole("toolbar")).toHaveCount(0);
});

test("titles sort, columns and grouping are kept", async ({ page }, info) => {
  await open(page);
  const first = page.getByRole("row").nth(1);
  await expect(first).toContainText("too few pages");
  await page.getByRole("columnheader", { name: "Title" }).getByRole("button").click();
  await expect(first).toContainText("Glass Garden");
  await page.getByRole("columnheader", { name: "Title" }).getByRole("button").click();
  await expect(first).toContainText("Steel Lantern");
  await page.getByRole("button", { name: "Table settings" }).click();
  await page.screenshot({ path: info.outputPath("settings.png") });
  await page.getByRole("checkbox", { name: "Scanlator" }).uncheck();
  await page.getByRole("button", { name: "Move Reason up" }).click();
  await page.getByRole("switch", { name: "Infinite scroll" }).click();
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("columnheader")).toHaveText(["", "Title", "Reason", "Source", "Date", ""]);
  await expect(page.getByRole("navigation", { name: "Pages" })).toHaveCount(0);
  await page.getByRole("button", { name: "Group by" }).click();
  await page.getByRole("dialog").getByRole("checkbox", { name: "Title" }).check();
  await page.getByRole("dialog").getByRole("checkbox", { name: "Source" }).check();
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(page.getByRole("columnheader")).toHaveText(["", "Title", "Reason", "Source", "Date", ""]);
  await expect(page.getByRole("button", { name: "Title: Glass Garden" })).toBeVisible();
  await expect(page.getByRole("row", { name: /Glass Garden 40 releases/ })).toBeVisible();
  await page.screenshot({ path: info.outputPath("grouped.png") });
});

test("a phone's row opens its title and its arrow the actions, and a range fills in", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const removed = await open(page);
  await main(page).getByRole("button", { name: /^More actions: .*Steel Lantern/ }).first().click();
  await page.screenshot({ path: info.outputPath("sheet.png") });
  await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
  await page.getByRole("button", { name: "Select", exact: true }).click();
  const ticks = main(page).getByRole("checkbox");
  await ticks.nth(1).click();
  await ticks.nth(5).click();
  await page.screenshot({ path: info.outputPath("range.png") });
  await page.getByRole("button", { name: "Fill in the 3 between" }).click();
  await page.getByRole("toolbar").getByRole("button", { name: "Remove from blocklist" }).click();
  await expect.poll(() => [...removed].sort((a, b) => a - b)).toEqual([2, 3, 4, 5, 6]);
  await page.getByRole("button", { name: "Filters" }).click();
  await page.getByRole("dialog").getByRole("button", { name: /^Source/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Harbor Manga" }).click();
  await page.screenshot({ path: info.outputPath("filters.png") });
  await page.getByRole("dialog").getByRole("button", { name: /^Show \d+ releases/ }).click();
  await expect(main(page).getByRole("status")).toContainText("releases");
});

test("a filter with many choices lists them all, with a search of its own", async ({ page }) => {
  await open(page, rows.map((r, i) => ({ ...r, sourceName: `Source ${String(i % 60).padStart(2, "0")}` })));
  await search(page).fill('source="Source 59"');
  await expect(main(page).getByRole("status")).toHaveText("2 of 120 releases");
  await main(page).getByRole("button", { name: "Filters" }).click();
  const panel = page.getByRole("complementary", { name: "Filters" });
  await expect(panel.getByRole("button", { name: /^Source \d\d$/ })).toHaveCount(60);
  await expect(panel.getByRole("button", { name: "Source 59", exact: true })).toHaveAttribute("aria-pressed", "true");
  // the picked one leads, the rest scroll, and picking one leaves the list where it is
  const choices = panel.getByRole("group", { name: "Source" });
  await expect(choices.getByRole("button").first()).toHaveText("Source 59");
  await choices.getByRole("button", { name: "Source 58", exact: true }).scrollIntoViewIfNeeded();
  const at = await choices.evaluate((el) => el.scrollTop);
  expect(at).toBeGreaterThan(0);
  await choices.getByRole("button", { name: "Source 58", exact: true }).click();
  await expect(search(page)).toHaveValue('source="Source 59","Source 58"');
  expect(await choices.evaluate((el) => el.scrollTop)).toBe(at);
  await choices.getByRole("button", { name: "Source 58", exact: true }).click();
  await panel.getByRole("searchbox", { name: "Find in Source" }).fill("44");
  await panel.getByRole("button", { name: "Source 44", exact: true }).click();
  await expect(search(page)).toHaveValue('source="Source 59","Source 44"');
  await expect(main(page).getByRole("status")).toHaveText("4 of 120 releases");
});
