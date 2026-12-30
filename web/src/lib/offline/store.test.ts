import { afterEach, expect, test, vi } from "vitest";

vi.mock("../../api/client", () => ({ apiUrl: (path: string) => path }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

test("each account has its own saved chapters, and the service worker is told whose turn it is", async () => {
  const chapter = (id: number) => ({ [id]: { id, seriesId: 1, seriesTitle: "", number: String(id), kind: "kept", pages: 1, saved: 1, bytes: 1, width: 0, at: 0 } });
  const kept = new Map([["mangarr.offline.v1:user:1", JSON.stringify(chapter(7))], ["mangarr.offline.v1:user:2", JSON.stringify(chapter(8))]]);
  vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
  const told: string[] = [];
  vi.stubGlobal("navigator", { serviceWorker: { controller: { postMessage: (m: { owner: string }) => told.push(m.owner) }, addEventListener: () => undefined } });
  const { savedChapters, setOfflineOwner } = await import("./store");
  const ids = () => Object.keys(savedChapters());

  expect(ids()).toEqual([]);
  setOfflineOwner("user:1", true);
  expect(ids()).toEqual(["7"]);
  setOfflineOwner("user:2", true);
  expect(ids()).toEqual(["8"]);
  setOfflineOwner("", true);
  expect(ids()).toEqual([]);
  // this browser's own copy of an old answer isn't the server's word
  setOfflineOwner("user:1", false);
  expect(ids()).toEqual(["7"]);
  expect(told).toEqual(["user:1", "user:2", ""]);
});
