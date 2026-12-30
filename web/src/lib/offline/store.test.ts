import { afterEach, expect, test, vi } from "vitest";

vi.mock("../../api/client", () => ({ apiUrl: (path: string) => path }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

test("each account has its own saved chapters", async () => {
  const chapter = (id: number) => ({ [id]: { id, seriesId: 1, seriesTitle: "", number: String(id), kind: "kept", pages: 1, saved: 1, bytes: 1, width: 0, at: 0 } });
  const kept = new Map([["mangarr.offline.v1:user:1", JSON.stringify(chapter(7))], ["mangarr.offline.v1:user:2", JSON.stringify(chapter(8))]]);
  vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
  vi.stubGlobal("navigator", { serviceWorker: { addEventListener: () => undefined } });
  const { savedChapters, setOfflineOwner } = await import("./store");
  const reload = vi.fn();
  vi.stubGlobal("location", { reload });
  const ids = () => Object.keys(savedChapters());

  expect(ids()).toEqual([]);
  setOfflineOwner("user:1");
  expect(ids()).toEqual(["7"]);
  setOfflineOwner("");
  expect(ids()).toEqual([]);
  setOfflineOwner("user:1");
  expect(ids()).toEqual(["7"]);
  expect(reload).not.toHaveBeenCalled();
  // someone else: the page starts over, so nothing it holds is taken for theirs
  setOfflineOwner("");
  setOfflineOwner("user:2");
  expect(reload).toHaveBeenCalledOnce();
  expect(ids()).toEqual([]);

  // details asked for as user 1 that arrive once user 2 is signed in aren't saved for either
  const open = vi.fn();
  vi.stubGlobal("caches", { open });
  vi.resetModules();
  const second = await import("./store");
  second.setOfflineOwner("user:2");
  expect(Object.keys(second.savedChapters())).toEqual(["8"]);
  await second.saveChapter({ id: 9, seriesId: 1, seriesTitle: "", number: "9", pages: [] } as unknown as Parameters<typeof second.saveChapter>[0], "kept", 720, "user:1");
  expect(Object.keys(second.savedChapters())).toEqual(["8"]);
  expect(open).not.toHaveBeenCalled();
});
