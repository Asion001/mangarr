import { test, expect, type Page } from "@playwright/test";

const account = {
  id: 7, format: "account", fileName: "Senkuro account", status: "review", progress: "", error: "", busy: false,
  createdAt: "2026-10-24T10:00:00Z", updatedAt: "2026-10-24T10:00:00Z",
  options: { onlyFavorites: false, rootFolderId: 1, profileId: 0, monitor: "unread", monitorNew: "all", searchMissing: true, categoryTags: true,
    categories: { Брошено: { skip: true } }, readState: true, userId: 0, pushProgress: true, matchMetadata: true, findByTitle: false, blockScanlators: false },
  info: { backupDate: "2026-10-24T10:00:00Z", categories: ["Читаю", "Брошено"], sources: { "8010": "Senkuro" }, entries: 1, moduleId: 3,
    lists: { Читаю: "reading", Брошено: "dropped" } },
  counts: { all: 1, ready: 1, selected: 1, "selected:ready": 1 },
};

const entry = {
  id: 1, importId: 7, position: 0, title: "Berserk", state: "ready", selected: true, message: "", updatedAt: "2026-10-24T10:00:00Z", chapterCount: 0, readCount: 111,
  data: { sourceId: "8010", sourceName: "Senkuro", url: "/manga/berserk", title: "Berserk", status: "ongoing", favorite: true, categories: ["Читаю"],
    readUpTo: { chapter: 112, page: 7 } },
  source: { moduleId: 3, sourceId: "8010", sourceName: "Senkuro", lang: "ru", url: "/manga/berserk", title: "Berserk", how: "exact" },
};

/** mockImports serves the import pages; it records the account request. */
async function mockImports(page: Page, entries: object[] = [entry]) {
  const sent: { body?: any; options?: any; patches: any[] } = { patches: [] };
  await page.route("**/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/auth/status")) return route.fulfill({ json: { authenticated: true, authDisabled: true, account: { kind: "anonymous", id: 0, permissions: ["admin"] } } });
    if (path.endsWith("/imports/accounts") && route.request().method() === "POST") {
      sent.body = route.request().postDataJSON();
      if (sent.body.token !== "good") return route.fulfill({ status: 422, json: { title: "Unprocessable Entity", status: 422, detail: "the site didn't accept the sign-in token; copy a fresh one" } });
      return route.fulfill({ status: 201, json: account });
    }
    if (path.endsWith("/imports/accounts"))
      return route.fulfill({ json: [{ moduleId: 3, sourceId: "8010", name: "Senkuro", lang: "ru", field: "Sign-in token", secret: true,
        steps: ["Sign in at senkuro.me in a computer browser.", "Copy the value of access_token and paste it here."] }] });
    if (path.endsWith("/imports/7/entries") && route.request().method() === "PATCH") {
      sent.patches.push(route.request().postDataJSON());
      return route.fulfill({ json: { changed: 1 } });
    }
    if (path.endsWith("/imports/7/entries")) return route.fulfill({ json: { items: entries, total: entries.length, page: 1, pageSize: 20000 } });
    if (path.endsWith("/imports/7")) return route.fulfill({ json: account });
    if (path.endsWith("/imports")) return route.fulfill({ json: [] });
    if (path.endsWith("/imports/7/options") && route.request().method() === "PUT") {
      sent.options = route.request().postDataJSON();
      return route.fulfill({ json: sent.options });
    }
    if (path.endsWith("/rootfolders"))
      return route.fulfill({ json: [
        { id: 1, name: "Manga", path: "/library/manga", languages: [], languageFolders: true, restricted: false },
        { id: 2, name: "Webtoons", path: "/library/webtoons", languages: ["en", "ko"], languageFolders: false, restricted: true },
      ] });
    if (path.endsWith("/settings/sources")) return route.fulfill({ json: { quickSearch: { enabled: false } } });
    return route.fulfill({ json: [] });
  });
  return sent;
}

test("reads a site account into an import and shows its lists", async ({ page }) => {
  const sent = await mockImports(page);
  await page.goto("/import");
  const card = page.locator("section", { has: page.getByRole("heading", { name: "From a site account" }) });
  await expect(card.locator("select")).toHaveValue("3:8010");
  await card.getByText("How to find it").click();
  await expect(card.getByText("Copy the value of access_token and paste it here.")).toBeVisible();

  await card.locator("input[type=password]").fill("bad");
  await card.getByRole("button", { name: "Read my lists" }).click();
  await expect(page.getByText(/didn't accept the sign-in token/)).toBeVisible();

  await card.locator("input[type=password]").fill(" good ");
  await card.getByRole("button", { name: "Read my lists" }).click();
  await expect(page).toHaveURL(/\/import\/7$/);
  expect(sent.body).toEqual({ moduleId: 3, sourceId: "8010", token: "good" });

  await expect(page.getByRole("columnheader", { name: "Manga in the account" })).toBeVisible();
  await expect(page.getByText("reached ch. 112, page 7")).toBeVisible();
  await expect(page.locator("section", { has: page.getByRole("heading", { name: "Import options" }) }).getByText("Lists", { exact: true })).toBeVisible();
  await expect(page.getByText("Search by title when a source can't be matched")).toHaveCount(0);
});

test("picks the import's library and each list's library from cards", async ({ page }) => {
  const sent = await mockImports(page);
  await page.goto("/import/7");
  const options = page.locator("section", { has: page.getByRole("heading", { name: "Import options" }) });
  await expect(options.getByRole("radio", { name: /Manga/ })).toBeChecked();
  await expect(options.getByText("Any language · Everyone")).toBeVisible();
  await options.getByRole("radio", { name: /Webtoons/ }).check();
  await expect.poll(() => sent.options?.rootFolderId).toBe(2);

  const list = options.getByRole("button", { name: /Library: Library above \(Webtoons\)/ }).first();
  await list.click();
  const pop = page.getByRole("dialog", { name: "Library" });
  await expect(pop.getByRole("radio", { name: /Library above/ })).toBeChecked();
  await pop.getByRole("radio", { name: /Manga/ }).click();
  await expect.poll(() => sent.options?.categories?.["Читаю"]?.rootFolderId).toBe(1);
  await expect(pop).toHaveCount(0);
});

test("reviews what each manga was matched to", async ({ page }) => {
  const review = { ...entry, id: 2, position: 1, title: "Paper Cranes", state: "review", selected: false, data: { ...entry.data, readUpTo: undefined, categories: ["Брошено"] }, readCount: 0, source: { ...entry.source, title: "Paper Crane", how: "title", score: 0.8 } };
  const none = { ...review, id: 3, position: 2, title: "Glass Garden", state: "failed", source: undefined, message: "nothing was found" };
  const sent = await mockImports(page, [entry, review, none]);
  await page.goto("/import/7");
  const main = page.getByRole("main");
  const row = (name: string) => page.getByRole("row").filter({ hasText: name });
  await expect(row("Paper Cranes")).toContainText("title 80%");
  await expect(row("Glass Garden")).toContainText("nothing was found");
  await row("Paper Cranes").getByRole("button", { name: "Accept" }).click();
  await expect.poll(() => sent.patches.at(-1)).toEqual({ ids: [2], accept: true });
  await row("Berserk").getByRole("switch", { name: "Import Berserk" }).click({ force: true });
  await expect.poll(() => sent.patches.at(-1)).toEqual({ ids: [1], selected: false });

  await main.getByRole("combobox", { name: "Search" }).fill("status!=ready list=Брошено");
  await expect(main.getByRole("status")).toHaveText("2 of 3 manga");
  await main.getByRole("button", { name: "Select all 2" }).click();
  await page.getByRole("toolbar", { name: "Selection" }).getByRole("button", { name: "Import them" }).click();
  await expect.poll(() => sent.patches.at(-1)).toEqual({ ids: [2, 3], selected: true });
  await expect(page.getByRole("toolbar")).toHaveCount(0);

  await row("Glass Garden").getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Pick source" }).click();
  await expect(page.getByRole("dialog", { name: "Source for Glass Garden" })).toBeVisible();
});

test("the review on a phone says what stays out and why", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const none = { ...entry, id: 3, position: 2, title: "Glass Garden", state: "failed", selected: false, source: undefined, message: "nothing was found" };
  await mockImports(page, [entry, none]);
  await page.goto("/import/7");
  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { name: "Manga to import" })).toBeVisible();
  await expect(main.getByRole("button", { name: /Glass Garden/ })).toContainText("Left out");
  await expect(main.getByRole("button", { name: /Glass Garden/ })).toContainText("nothing was found");
  await expect(main.getByRole("button", { name: /Berserk/ })).not.toContainText("Left out");
  // a skipped list has nothing to pick
  await expect(main.getByRole("button", { name: /Library: Library above/ }).nth(1)).toBeDisabled();
  // the list keeps its distance from the options above it
  const options = await page.locator("section", { has: page.getByRole("heading", { name: "Import options" }) }).boundingBox();
  const search = await main.getByRole("combobox", { name: "Search" }).boundingBox();
  expect(search!.y - (options!.y + options!.height)).toBeGreaterThanOrEqual(16);
});
