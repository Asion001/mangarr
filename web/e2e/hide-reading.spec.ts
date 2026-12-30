import { expect, test } from "@playwright/test";

const shelf = { user: "me", items: [{ seriesId: 1, title: "Steel Lantern", coverUrl: "", read: 2, total: 98, page: 5, lastReadAt: "2026-09-01T00:00:00Z", next: { chapterId: 3, number: "3", available: true } }] };

test("the titles you are reading can be hidden from the library, on this kind of device only", async ({ page }) => {
  await page.addInitScript(() => localStorage.getItem("mangarr:ui:anonymous:0") ?? localStorage.setItem("mangarr:ui:anonymous:0", JSON.stringify({ locale: "en", mode: "reading" })));
  await page.route("**/api/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/auth/status")) return route.fulfill({ json: { authenticated: true, authDisabled: true, account: { kind: "anonymous", id: 0, permissions: ["admin"] } } });
    if (path.endsWith("/series/search")) return route.fulfill({ json: { page: 1, pageSize: 36, total: 0, totalSize: 0, languages: ["en"], genres: [], genreCounts: {}, items: [] } });
    if (path.endsWith("/reading/shelf")) return route.fulfill({ json: shelf });
    if (path.endsWith("/health")) return route.fulfill({ json: { checks: [] } });
    return route.fulfill({ json: [] });
  });
  const heading = page.getByRole("heading", { name: "Continue reading" });
  const show = page.getByRole("button", { name: "Show what you're reading" });
  await page.goto("/");
  await expect(heading).toBeVisible();
  await page.getByRole("button", { name: "Hide what you're reading" }).click();
  await expect(heading).toHaveCount(0);
  await expect(show).toBeVisible();
  await page.reload();
  await expect(show).toBeVisible();
  await expect(heading).toHaveCount(0);

  // a phone has its own choice
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(heading).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 720 });
  await show.click();
  await expect(heading).toBeVisible();
  await page.reload();
  await expect(heading).toBeVisible();
});
