import { describe, expect, it, vi } from "vitest";
import type { Chapter } from "../../api/client";
import { chapterActions, sourceOf, type ChapterHandlers } from "./chapterCells";

// the offline store and the api client need a page; the actions do not
vi.mock("../../lib/offline/store", () => ({ saving: () => false, useSavedChapters: () => ({}) }));
vi.mock("../../components/ui", () => ({ Badge: () => null, Progress: () => null }));

const release = { id: 1, sourceName: "Lantern Scans", priority: 2, removed: false, blocklisted: false };
const chapter = (over: object) => ({ id: 7, number: "7", monitored: true, state: "missing", releases: [], readBy: [], ...over }) as unknown as Chapter;
const h = (over: Partial<ChapterHandlers> = {}): ChapterHandlers => ({
  manage: false, save: vi.fn(), unsave: vi.fn(), mark: vi.fn(), search: vi.fn(), restore: vi.fn(), monitor: vi.fn(), queue: vi.fn(), explain: vi.fn(), details: vi.fn(), ...over,
});
const main = (c: Chapter, over?: Partial<ChapterHandlers>) => chapterActions(c, h(over)).filter((a) => a.main).map((a) => a.label).join();
const rest = (c: Chapter, over?: Partial<ChapterHandlers>) => chapterActions(c, h(over)).filter((a) => !a.main).map((a) => a.label);
const top = "Move to the top of the queue";
const remove = "Delete chapter file";

describe("chapterActions", () => {
  it("offers reading first to a reader, and nothing that manages files", () => {
    const c = chapter({ file: { id: 1 }, releases: [release] });
    expect(main(c)).toBe("Read");
    expect(main(c, { next: true })).toBe("Continue");
    expect(rest(c, { canSave: true, remove: vi.fn() })).toEqual(["Save on this device", "Mark read", "Mark previous chapters read", "Mark previous chapters unread", "Chapter details"]);
    expect(main(chapter({}))).toBe("");
  });
  it("offers what gets the file while managing", () => {
    const m = { manage: true };
    expect(main(chapter({ releases: [release] }), m)).toBe("Download");
    expect(main(chapter({ releases: [release], state: "failed" }), m)).toBe("Try again");
    expect(main(chapter({}), m)).toBe("Search");
    expect(main(chapter({ state: "cleaned" }), m)).toBe("Restore");
    expect(main(chapter({ file: { id: 1 } }), m)).toBe("");
    expect(main(chapter({ releases: [release], job: { id: 3, status: "queued" } }), m)).toBe("");
    expect(rest(chapter({ file: { id: 1 } }), m)).toContain("Read");
  });
  it("offers queue moves and deleting only to those who may", () => {
    const queued = chapter({ releases: [release], job: { id: 3, status: "queued" } });
    expect(rest(queued, { manage: true })).not.toContain(top);
    expect(rest(queued, { manage: true, queues: true })).toEqual(expect.arrayContaining([top, "Move to the end of the queue", "Pause"]));
    const file = chapter({ file: { id: 1 } });
    expect(rest(file, { manage: true })).not.toContain(remove);
    expect(rest(file, { manage: true, remove: vi.fn() })).toContain(remove);
    expect(rest({ ...queued, file: file.file }, { manage: true, remove: vi.fn() })).not.toContain(remove);
  });
});

it("names the first usable source", () => {
  expect(sourceOf(chapter({ releases: [{ ...release, sourceName: "Gone", priority: 1, removed: true }, release] }))).toBe("Lantern Scans");
  expect(sourceOf(chapter({}))).toBe("");
});
