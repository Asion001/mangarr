import { describe, expect, it } from "vitest";
import { oldFilter, shelfKeys, shelfSort, shelfText } from "./shelfState";

describe("Discover shelves", () => {
  it("asks the server for the list's order, in its usual direction or turned around", () => {
    expect(shelfSort("recommendations", "")).toEqual({ sort: "recommended" });
    expect(shelfSort("recently-updated", "")).toEqual({ sort: "recently-updated", order: undefined });
    expect(shelfSort("recently-updated", "updated")).toEqual({ sort: "recently-updated", order: "asc" });
    expect(shelfSort("recommendations", "-added")).toEqual({ sort: "newest", order: undefined });
    expect(shelfSort("recommendations", "title")).toEqual({ sort: "title", order: undefined });
    expect(shelfSort("recommendations", "-title")).toEqual({ sort: "title", order: "desc" });
    expect(shelfSort("recommendations", "rating")).toEqual({ sort: "rating", order: "asc" });
    expect(shelfSort("popular", "")).toEqual({ sort: "popularity" });
    expect(shelfSort("popular", "-updated")).toEqual({ sort: "recently-updated" });
  });

  it("keeps the words of popular titles in the browser", () => {
    expect(shelfText("popular", 'Quiet language=en,uk harbour source="Cloud Catalog"')).toEqual({ sent: 'language=en,uk source="Cloud Catalog"', words: ["quiet", "harbour"] });
    expect(shelfText("recommendations", "quiet genre=Drama")).toEqual({ sent: "quiet genre=Drama", words: [] });
    // a filter only the library's shelves know is a word here
    expect(shelfText("popular", "status=ongoing")).toEqual({ sent: "", words: ["status=ongoing"] });
  });

  it("reads the filters of older links", () => {
    expect(oldFilter("popular", "lang", "uk")).toEqual(["language", ["=uk"]]);
    expect(oldFilter("popular", "inLibrary", "false")).toEqual(["added", ["=no"]]);
    expect(oldFilter("popular", "genre", "Drama")).toEqual(["", []]);
    expect(oldFilter("recommendations", "inLibrary", "true")).toEqual(["", []]);
    expect(oldFilter("recommendations", "tag", "Moon travel")).toEqual(["genre", ['="Moon travel"']]);
    expect(oldFilter("recommendations", "rootFolderId", "2")).toEqual(["library", ["=2"]]);
    expect(shelfKeys.popular).not.toContain("genre");
  });
});
