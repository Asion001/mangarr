import { test, expect, type Page } from "@playwright/test";

const base = {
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
async function mockImports(page: Page, entries: object[] = [entry], change: object = {}) {
  const account = { ...base, ...change };
  const sent: { body?: any; options?: any; patches: any[]; runs: number; uploaded?: string | null } = { patches: [], runs: 0 };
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
    if (path.endsWith("/imports/7/run")) {
      sent.runs++;
      return route.fulfill({ json: {} });
    }
    if (path.endsWith("/imports") && route.request().method() === "POST") {
      sent.uploaded = new URL(route.request().url()).searchParams.get("fileName");
      return route.fulfill({ status: 201, json: account });
    }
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
  await page.getByRole("button", { name: "Site account" }).click();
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
  await expect(page.getByRole("heading", { name: "Lists" })).toBeVisible();
  await page.getByRole("button", { name: "Change" }).click();
  await expect(page.getByRole("dialog", { name: "Import options" }).getByText("Tag series with their lists")).toBeVisible();
  await expect(page.getByText("Search by title when a source can't be matched")).toHaveCount(0);
});

test("takes a dropped backup on the start page", async ({ page }) => {
  const sent = await mockImports(page);
  await page.goto("/import");
  await expect(page.getByRole("button", { name: "App backup" })).toHaveAttribute("aria-pressed", "true");
  await page.getByText("How to make a backup").click();
  await expect(page.getByText("More, Backup and restore, Create backup")).toBeVisible();
  const files = await page.evaluateHandle(() => {
    const d = new DataTransfer();
    d.items.add(new File(["x"], "app_backup.tachibk"));
    return d;
  });
  await page.getByRole("heading", { name: "Earlier imports" }).dispatchEvent("drop", { dataTransfer: files });
  await expect(page).toHaveURL(/\/import\/7$/);
  expect(sent.uploaded).toBe("app_backup.tachibk");
});

test("picks the import's library, and each list's own", async ({ page }) => {
  const sent = await mockImports(page);
  await page.goto("/import/7");
  await expect(page.getByText("From the first unread chapter")).toBeVisible();
  await expect(page.getByText("Downloaded right away, new ones too")).toBeVisible();
  await page.getByRole("button", { name: "Change" }).click();
  const options = page.getByRole("dialog", { name: "Import options" });
  await expect(options.getByRole("radio", { name: /Manga/ })).toBeChecked();
  await expect(options.getByText("Any language · Everyone")).toBeVisible();
  await options.getByRole("radio", { name: /Webtoons/ }).check();
  await expect.poll(() => sent.options?.rootFolderId).toBe(2);
  await options.getByRole("button", { name: "Done" }).click();
  await expect(options).toHaveCount(0);

  const list = page.getByRole("combobox", { name: "Library for Читаю" });
  await expect(list.locator("option").first()).toHaveText("Webtoons (same as the import)");
  await list.selectOption("Manga");
  await expect.poll(() => sent.options?.categories?.["Читаю"]?.rootFolderId).toBe(1);
  await expect(page.getByRole("combobox", { name: "Library for Брошено" })).toBeDisabled();
  await page.getByRole("switch", { name: "Import Брошено" }).click({ force: true });
  await expect.poll(() => sent.options?.categories?.["Брошено"]?.skip).toBe(false);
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
  await expect(main.getByRole("button", { name: /^Glass Garden/ })).toContainText("Left out");
  await expect(main.getByRole("button", { name: /^Glass Garden/ })).toContainText("nothing was found");
  await expect(main.getByRole("button", { name: /^Berserk/ })).not.toContainText("Left out");
  // the bar with Import stays on the screen
  const bar = main.getByRole("region", { name: "Import", exact: true });
  await expect(bar).toContainText("1 of 1 chosen");
  await expect(bar.getByRole("button", { name: "Import 1" })).toBeInViewport();
  // the list keeps its distance from what is above it
  const lists = await main.getByRole("group", { name: "Lists" }).boundingBox();
  const search = await main.getByRole("combobox", { name: "Search" }).boundingBox();
  expect(search!.y - (lists!.y + lists!.height)).toBeGreaterThanOrEqual(16);
});

test("options and lists open in a sheet on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const sent = await mockImports(page);
  await page.goto("/import/7");
  const main = page.getByRole("main");
  await main.getByRole("button", { name: /^Reading progress/ }).click();
  const progress = page.getByRole("dialog", { name: "Reading progress" });
  await progress.getByRole("switch", { name: "Import read chapters" }).click();
  await expect.poll(() => sent.options?.readState).toBe(false);
  await progress.getByRole("button", { name: "Done" }).click();

  await expect(main.getByRole("button", { name: /Брошено/ })).toContainText("not imported");
  await main.getByRole("button", { name: /Брошено/ }).click();
  const list = page.getByRole("dialog", { name: "Брошено" });
  await expect(list.getByRole("combobox", { name: "Library for Брошено" })).toBeDisabled();
  await list.getByRole("switch", { name: "Import this list" }).click();
  await expect.poll(() => sent.options?.categories?.["Брошено"]?.skip).toBe(false);
  await list.getByRole("button", { name: "Done" }).click();
  await expect(list).toHaveCount(0);
});

test("a finished import says how it went and tries the failed manga again", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const done = { ...entry, state: "imported", seriesId: 4 };
  const failed = { ...entry, id: 2, position: 1, title: "Iron Orchard", state: "failed", message: "the source did not answer" };
  const sent = await mockImports(page, [done, failed], { status: "done", counts: { all: 3, imported: 1, failed: 1, ready: 1, selected: 2, "selected:imported": 1, "selected:failed": 1 } });
  await page.goto("/import/7");
  const result = page.getByRole("region", { name: "Result" });
  await expect(result).toContainText("1 imported, 1 failed");
  await expect(result).toContainText("Left out: 1");
  await expect(result.getByRole("link", { name: "Open library" })).toHaveAttribute("href", "/");
  await expect(page.getByRole("region", { name: "Import", exact: true })).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Manga in this import" }).getByRole("button").first()).toContainText("Iron Orchard");
  await expect(page.getByRole("heading", { name: "Lists" })).toHaveCount(0);
  await page.getByRole("button", { name: /^Import options/ }).click();
  await expect(page.getByRole("heading", { name: "Lists" })).toBeVisible();
  await result.getByRole("button", { name: "Retry failed (1)" }).click();
  await expect.poll(() => sent.runs).toBe(1);
});
