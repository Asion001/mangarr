import { expect, test, type Page } from "@playwright/test";

const today = new Date();
today.setHours(11, 52, 0, 0);
const earlier = new Date(today.getTime() - 6 * 86_400_000);
const event = (id: number, eventType: string, seriesTitle: string, chapter: string, at: Date, requestedBy: object, data: object = {}) => ({
  id, seriesId: id, seriesTitle, chapter, eventType, sourceTitle: "", data, createdAt: at.toISOString(), requestedBy,
});
const items = [
  event(1, "imported", "Paper Lanterns", "40", today, { kind: "user", name: "Mika", via: "request" }, { source: "Source A" }),
  event(2, "processed", "Salt and Cedar", "107", today, { kind: "user", name: "Tove", via: "reading" }, { pages: "24" }),
  event(3, "failed", "Harbour Nine", "5", earlier, { kind: "unknown" }, { error: "The source did not answer" }),
  event(4, "deleted", "Night Ferry", "2", earlier, { kind: "auto", via: "auto" }, { reason: "file missing on disk" }),
];

async function mock(page: Page) {
  const requests: URL[] = [];
  await page.addInitScript(() => localStorage.setItem("mangarr:ui:anonymous:0", JSON.stringify({ locale: "en", mode: "editing" })));
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path.endsWith("/auth/status")) return route.fulfill({ json: { authenticated: true, authDisabled: true, account: { kind: "anonymous", id: 0, permissions: ["admin"] } } });
    if (path.endsWith("/history/filters")) return route.fulfill({ json: { requesters: [{ value: "5", by: { kind: "user", name: "Mika" } }], sources: [] } });
    if (path.endsWith("/history")) {
      requests.push(url);
      const types = url.searchParams.getAll("eventType").flatMap((v) => v.split(","));
      const q = url.searchParams.get("q")?.toLowerCase();
      const found = items.filter((h) => (!types.length || types.includes(h.eventType)) && (!q || h.seriesTitle.toLowerCase().includes(q)));
      return route.fulfill({ json: { items: found, total: found.length, page: 1, pageSize: 50 } });
    }
    if (path.endsWith("/api/v1/series")) return route.fulfill({ json: [{ id: 3, title: "Harbour Nine", metadata: {}, editions: [] }] });
    if (path.endsWith("/health")) return route.fulfill({ json: { checks: [] } });
    return route.fulfill({ json: [] });
  });
  return requests;
}

test("history reads in plain words, by day", async ({ page }, testInfo) => {
  const requests = await mock(page);
  await page.goto("/activity/history");
  await expect(page.getByRole("heading", { name: "Today", level: 2 })).toBeVisible();
  await expect(page.getByRole("main").getByRole("heading", { level: 2 })).toHaveCount(2);
  const row = (title: string) => page.getByRole("row").filter({ hasText: title });
  await expect(row("Paper Lanterns")).toContainText(/Downloaded.*Chapter 40.*Source A.*Mika.*by request/);
  await expect(row("Salt and Cedar")).toContainText(/Processed.*24 pages.*Tove.*while reading/);
  await expect(row("Harbour Nine")).toContainText(/Failed.*The source did not answer.*Not recorded/);
  await expect(row("Night Ferry")).toContainText(/Removed.*File missing on disk.*Automatic/);
  // the steps on the way are left out until asked for
  expect(requests.at(-1)?.searchParams.getAll("skipType").join()).toContain("grabbed");
  await page.screenshot({ path: testInfo.outputPath("history.png") });
  await page.getByText("Show every step").click();
  await expect.poll(() => requests.at(-1)?.searchParams.has("skipType")).toBe(false);
});

test("history is searched and filtered, and the filters live in the address", async ({ page }) => {
  const requests = await mock(page);
  await page.goto("/activity/history");
  await page.getByRole("searchbox", { name: "Search title or chapter" }).fill("salt");
  await expect(page.getByRole("row")).toHaveCount(2); // the header and one event
  await expect(page).toHaveURL(/q=salt/);
  await page.getByRole("button", { name: "Failed", exact: true }).click();
  await expect(page.getByText("Nothing matches these filters")).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await page.getByRole("combobox", { name: "Requested by" }).selectOption("Mika");
  await page.getByRole("combobox", { name: "Time" }).selectOption("Last 7 days");
  await expect.poll(() => requests.at(-1)?.search).toMatch(/requestedBy=5/);
  await expect.poll(() => requests.at(-1)?.search).toMatch(/days=7/);
  await expect(page.getByRole("searchbox")).toHaveValue("");
});

test("a title's history link shows that title until it is cleared", async ({ page }) => {
  const requests = await mock(page);
  await page.goto("/activity/history?series=3");
  await expect.poll(() => requests.at(-1)?.searchParams.get("seriesId")).toBe("3");
  await page.getByRole("button", { name: "Title: Harbour Nine" }).click();
  await expect(page).not.toHaveURL(/series=/);
});

test("on a phone history is cards that fit the screen", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mock(page);
  await page.goto("/activity/history");
  await expect(page.getByRole("listitem").filter({ hasText: "Paper Lanterns" })).toContainText("Mika, by request");
  await page.getByRole("combobox", { name: "What happened" }).selectOption("Failed");
  await expect(page.getByRole("listitem").filter({ hasText: "Paper Lanterns" })).toHaveCount(0);
  await page.getByRole("combobox", { name: "What happened" }).selectOption("Everything");
  await expect(page.getByRole("listitem").filter({ hasText: "Paper Lanterns" })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("history-phone.png") });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
