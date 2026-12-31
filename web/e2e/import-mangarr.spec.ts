import { test, expect, type Page } from "@playwright/test";

const at = "2026-10-24T10:00:00Z";
const base = {
  id: 9, format: "mangarr", fileName: "manga.example.com", status: "review", progress: "", error: "", busy: false, createdAt: at, updatedAt: at, connected: true,
  remoteUrl: "https://manga.example.com",
  options: { onlyFavorites: false, rootFolderId: 1, profileId: 0, monitor: "keep", monitorNew: "all", searchMissing: true, categoryTags: true, categories: {},
    readState: true, userId: 0, pushProgress: true, matchMetadata: true, findByTitle: false, blockScanlators: true, chapters: "copy", readers: {} },
  info: { backupDate: at, categories: ["Comics", "Artbooks"], sources: {}, entries: 2, readers: ["mika"], readChapters: { mika: 41 }, files: 12, filesSize: 3 * 1024 ** 3 },
  counts: { all: 2, ready: 2, selected: 2, "selected:ready": 2 },
};
const title = (id: number, name: string, library: string) => ({
  id, importId: 9, position: id, title: name, state: "ready", selected: true, message: "", updatedAt: at, chapterCount: 8, readCount: 0, files: 6, filesSize: 1.5 * 1024 ** 3,
  data: { sourceId: "1", url: "/" + id, title: name, favorite: true, categories: [library], mangarr: { library, language: "en", sources: [{ sourceId: "1", name: "Source", lang: "en", url: "/" + id }] } },
});

async function mock(page: Page, start: object = {}) {
  const state = { imp: { ...base, ...start } as any, connect: undefined as any, options: undefined as any, paused: [] as boolean[], uploaded: "" };
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const method = route.request().method();
    if (path.endsWith("/auth/status")) return route.fulfill({ json: { authenticated: true, authDisabled: true, account: { kind: "anonymous", id: 0, permissions: ["admin"] } } });
    if (path.endsWith("/imports/mangarr/file")) {
      state.uploaded = url.searchParams.get("fileName") ?? "";
      return route.fulfill({ status: 201, json: state.imp });
    }
    if (path.endsWith("/imports/mangarr")) {
      state.connect = route.request().postDataJSON();
      if (state.connect.apiKey !== "good") return route.fulfill({ status: 422, json: { title: "Unprocessable Entity", status: 422, detail: "manga.example.com doesn't accept the API key" } });
      return route.fulfill({ status: 201, json: state.imp });
    }
    if (path.endsWith("/imports/9/copy")) {
      const { paused } = route.request().postDataJSON();
      state.paused.push(paused);
      state.imp = { ...state.imp, copy: { ...state.imp.copy, paused } };
      return route.fulfill({ json: state.imp });
    }
    if (path.endsWith("/imports/9/options") && method === "PUT") {
      state.options = route.request().postDataJSON();
      state.imp = { ...state.imp, options: state.options };
      return route.fulfill({ json: state.imp });
    }
    if (path.endsWith("/imports/9/entries")) return route.fulfill({ json: { items: [title(1, "Steel Lantern", "Comics"), title(2, "Quiet Orchard", "Artbooks")], total: 2, page: 1, pageSize: 20000 } });
    if (path.endsWith("/imports/9")) return route.fulfill({ json: state.imp });
    if (path.endsWith("/rootfolders")) return route.fulfill({ json: [{ id: 1, name: "Manga", path: "/library/manga", languages: [], languageFolders: true, restricted: false, freeSpace: 2 * 1024 ** 3 }] });
    if (path.endsWith("/users")) return route.fulfill({ json: [{ id: 4, username: "sam", displayName: "" }] });
    if (path.endsWith("/settings/sources")) return route.fulfill({ json: { quickSearch: { enabled: false } } });
    return route.fulfill({ json: [] });
  });
  return state;
}

test("connects to another server and chooses what comes over", async ({ page }) => {
  const state = await mock(page);
  await page.goto("/import");
  await page.getByRole("button", { name: "Mangarr server" }).click();
  await page.getByLabel("Address").fill(" https://manga.example.com ");
  await page.getByLabel("API key").fill("bad");
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(page.getByText(/doesn't accept the API key/)).toBeVisible();
  await page.getByLabel("API key").fill("good");
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(page).toHaveURL(/\/import\/9$/);
  expect(state.connect).toEqual({ url: "https://manga.example.com", apiKey: "good" });

  // 3 GB don't fit into the 2 GB that are free
  await expect(page.getByText("3 GB, 2 GB is free here")).toBeVisible();
  await expect(page.getByText(/too little free space/)).toBeVisible();
  await expect(page.getByText("chapters read: 41")).toBeVisible();
  await page.getByLabel("Who gets the progress of mika").selectOption("4");
  await expect.poll(() => state.options?.readers).toEqual({ mika: 4 });
  await page.getByRole("switch", { name: "Import Artbooks" }).click({ force: true });
  await expect.poll(() => state.options?.categories).toEqual({ Artbooks: { skip: true } });
  await page.getByText("Download again").click();
  await expect.poll(() => state.options?.chapters).toBe("download");
  await expect(page.getByRole("row").filter({ hasText: "Steel Lantern" })).toContainText("6 of 8");
});

test("takes a library file, which can't copy chapters without a connection", async ({ page }) => {
  const state = await mock(page, { connected: false, remoteUrl: "" });
  await page.goto("/import/mangarr");
  await expect(page.getByRole("button", { name: "Mangarr server" })).toHaveAttribute("aria-pressed", "true");
  await page.locator("input[type=file]").setInputFiles({ name: "mangarr_library.zip", mimeType: "application/zip", buffer: Buffer.alloc(64) });
  await expect(page).toHaveURL(/\/import\/9$/);
  expect(state.uploaded).toBe("mangarr_library.zip");
  await expect(page.getByLabel("Address")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Import 2/ })).toBeDisabled();
  await page.getByText("Download again").click();
  await expect(page.getByRole("button", { name: /^Import 2/ })).toBeEnabled();
  await expect(page.getByLabel("Address")).toHaveCount(0);
});

test("pauses and continues copying", async ({ page }) => {
  const state = await mock(page, { status: "done", counts: { all: 2, imported: 2 }, copy: { waiting: 8, done: 4, failed: 1, skipped: 0, doneBytes: 1024 ** 3, allBytes: 3 * 1024 ** 3, paused: false, connected: true } });
  await page.goto("/import/9");
  await expect(page.getByText("4 of 12, 1 GB of 3 GB")).toBeVisible();
  await expect(page.getByText("Import options")).toHaveCount(0);
  await page.getByRole("button", { name: "Pause copying" }).click();
  await expect(page.getByText("Copying is paused")).toBeVisible();
  await page.getByRole("button", { name: "Continue copying" }).click();
  await expect(page.getByText("Copying chapters")).toBeVisible();
  expect(state.paused).toEqual([true, false]);
});
