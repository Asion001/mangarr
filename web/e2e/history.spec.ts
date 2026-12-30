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
      const q = url.searchParams.get("q")?.toLowerCase().replace(/\S+[=<>]\S+/g, "").trim();
      const found = items.filter((h) => (!types.length || types.includes(h.eventType)) && (!q || h.seriesTitle.toLowerCase().includes(q)));
      return route.fulfill({ json: { items: found, total: found.length, page: 1, pageSize: 50 } });
    }
    if (path.endsWith("/api/v1/series")) return route.fulfill({ json: [{ id: 3, title: "Harbour Nine", metadata: {}, editions: [] }] });
    if (path.endsWith("/health")) return route.fulfill({ json: { checks: [] } });
    return route.fulfill({ json: [] });
  });
  return requests;
}

test("history stands in days and titles, in plain words", async ({ page }, testInfo) => {
  const requests = await mock(page);
  await page.goto("/activity/history");
  const row = (text: string | RegExp) => page.getByRole("row").filter({ hasText: text });
  await expect(row(/Today.*2 events/)).toBeVisible();
  await expect(row(/Paper Lanterns.*1 event/)).toBeVisible();
  await expect(row("Chapter 40")).toContainText(/11:52.*Downloaded.*Chapter 40.*Source A.*Mika.*by request/);
  await expect(row("Chapter 107")).toContainText(/Processed.*24 pages.*Tove.*while reading/);
  await expect(row("Chapter 5")).toContainText(/Failed.*The source did not answer.*Not recorded/);
  await expect(row("Chapter 2")).toContainText(/Removed.*File missing on disk.*Automatic/);
  // days and titles are put together by the server, on the viewer's clock
  expect(requests.at(-1)?.searchParams.get("sort")).toBe("-day,title");
  expect(requests.at(-1)?.searchParams.has("utcOffset")).toBe(true);
  // the steps on the way are left out until asked for
  expect(requests.at(-1)?.searchParams.getAll("skipType").join()).toContain("grabbed");
  await page.screenshot({ path: testInfo.outputPath("history.png") });
  await page.getByRole("button", { name: "More actions" }).first().click();
  await page.getByRole("menuitem", { name: "Show every step" }).click();
  await expect.poll(() => requests.at(-1)?.searchParams.has("skipType")).toBe(false);
});

test("history is searched and filtered by typing, and the text lives in the address", async ({ page }) => {
  const requests = await mock(page);
  await page.goto("/activity/history");
  const search = page.getByRole("combobox", { name: "Search" });
  await search.fill("salt");
  await expect(page.getByText("Chapter 107")).toBeVisible();
  await expect(page.getByText("Chapter 40")).toHaveCount(0);
  await expect(page).toHaveURL(/q=salt/);
  await search.fill("event=found by=mika days<7");
  // a person is asked for by id, and a step that is named is shown
  await expect.poll(() => requests.at(-1)?.searchParams.get("q")).toBe("event=found by=5 days<7");
  expect(requests.at(-1)?.searchParams.has("skipType")).toBe(false);
});

test("older links to history keep working", async ({ page }) => {
  const requests = await mock(page);
  await page.goto("/activity/history?event=removed&by=5&days=7&series=3");
  await expect.poll(() => requests.at(-1)?.searchParams.get("q")).toContain("series=3");
  const q = requests.at(-1)!.searchParams.get("q")!;
  expect(q).toContain("event=deleted,cleaned");
  expect(q).toContain("by=5");
  expect(q).toContain("days<7");
  await expect(page.getByRole("combobox", { name: "Search" })).toHaveValue(/series="Harbour Nine"/);
});

test("on a phone history is rows by day that fit the screen", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mock(page);
  await page.goto("/activity/history");
  const main = page.getByRole("main");
  await expect(main.getByRole("button", { name: /Paper Lanterns.*Chapter 40/ })).toContainText(/Downloaded/);
  await page.screenshot({ path: testInfo.outputPath("history-phone.png") });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
