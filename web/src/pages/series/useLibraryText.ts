import { useSearchParams } from "react-router";
import { useKeptText } from "../../lib/keptText";
import { joinValues, setRules } from "../../lib/listQuery";
import { useOldFilters } from "../../lib/useOldFilters";

/** libraryKeys are every filter the library knows; "owner" says whose lists list means, and stays in the browser. */
export const libraryKeys = ["reading", "status", "downloads", "genre", "list", "owner", "language", "library", "monitored", "following", "by", "score", "year", "chapters", "missing", "size", "added", "read"];

const storageKey = "mangarr:library:filters";
// what this browser remembered before filters were text, by its old name
const before: Record<string, string> = { reading: "reading", status: "status", downloads: "downloads", language: "language", monitored: "monitored", following: "following" };

/** remembered is what a browser kept before filters were text. */
function remembered(): string {
  try {
    let text = "";
    for (const [name, key] of Object.entries(before)) {
      const value = localStorage.getItem(`mangarr:library:${name}`);
      if (value) text = setRules(text, key, joinValues([key === "following" ? "yes" : value], false));
    }
    return text;
  } catch {
    return "";
  }
}

const oldNames = ["filter", "monitored", "status", "downloads", "reading", "following", "requestedBy", "root", "language", "genre", "genreMatch", "listUser", "list"];
// the single "Show" choice of long ago
const shows: Record<string, [string, string]> = {
  following: ["following", "yes"], monitored: ["monitored", "yes"], missing: ["downloads", "missing"],
  ongoing: ["status", "ongoing"], completed: ["status", "completed"], unread: ["reading", "unread"], reading: ["reading", "reading"],
};

/**
 * useLibraryText is the library's search text. Its filters are remembered in
 * this browser and come back on the next visit, unless the address has its
 * own; the words typed are not. names turns the ids of older links into the
 * names filters use, or undefined while they aren't known yet.
 */
export function useLibraryText(text: string, setText: (s: string) => void, names: (field: "list" | "owner" | "library" | "by", id: string) => string | undefined): [string, (s: string) => void] {
  const [params] = useSearchParams();
  useOldFilters(oldNames, (name, value) => {
    if (name === "filter") return shows[value] ? [shows[value][0], [`=${shows[value][1]}`]] : ["", []];
    if (name === "genreMatch") return ["", []];
    if (name === "genre") return ["genre", joinValues(value.split(",").filter(Boolean), params.get("genreMatch") !== "any")];
    if (name === "following") return ["following", value === "1" ? ["=yes"] : []];
    if (name === "list" && params.has("listUser")) return undefined; // whose list it is comes first
    const field = ({ list: "list", listUser: "owner", root: "library", requestedBy: "by" } as const)[name];
    const said = field && value ? names(field, value) : value;
    return said === undefined ? undefined : [field ?? name, joinValues(said ? [said] : [], false)];
  });
  return useKeptText({ keys: libraryKeys, storageKey, text, setText, own: params.has("q") || oldNames.some((n) => params.has(n)), old: remembered });
}
