import { t } from "../../lib/i18n/core";
import { useMemo, useState } from "react";
import { Search } from "lucide-react";
import { Input, Segmented } from "../../components/ui";
import { genreName } from "../../lib/genres";
import { ChoiceChip } from "./ChoiceChip";

export type GenreMatch = "all" | "any";

// how many genres show before typing, and at most while searching
const COMMON = 16;
const FOUND = 40;

/**
 * GenrePicker picks several genres and tags: the picked ones first, then the
 * library's most common; typing finds the rest.
 */
export function GenrePicker({
  genres,
  counts,
  value,
  onChange,
  match,
  onMatch,
}: {
  /** the library's genres and tags, most common first */
  genres: string[];
  counts?: Record<string, number>;
  value: string[];
  onChange: (v: string[]) => void;
  match: GenreMatch;
  onMatch: (m: GenreMatch) => void;
}) {
  const [query, setQuery] = useState("");
  const { shown, more } = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    const matches = (g: string) => !needle || genreName(g).toLocaleLowerCase().includes(needle) || g.toLocaleLowerCase().includes(needle);
    // a picked genre the library no longer has still shows, so it can be unpicked
    const picked = value.filter(matches);
    const rest = genres.filter((g) => !value.includes(g) && matches(g));
    const room = needle ? FOUND : COMMON;
    return { shown: [...picked, ...rest.slice(0, room)], more: Math.max(0, rest.length - room) };
  }, [genres, value, query]);
  const toggle = (g: string) => onChange(value.includes(g) ? value.filter((v) => v !== g) : [...value, g]);

  return (
    <div className="flex flex-col gap-2.5">
      <label className="relative block">
        <span className="sr-only">{t("Search genres and tags…")}</span>
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" />
        <Input type="search" className="h-9 pl-9 max-sm:h-11 max-sm:text-base" placeholder={t("Search genres and tags…")} value={query} onChange={(e) => setQuery(e.target.value)} />
      </label>
      <Segmented<GenreMatch>
        label={t("Series must have")}
        value={match}
        onChange={onMatch}
        options={[
          { value: "all", label: t("All of them") },
          { value: "any", label: t("Any of them") },
        ]}
      />
      <div role="group" aria-label={t("Genres and tags")} className="flex flex-wrap gap-1.5">
        {shown.map((g) => <ChoiceChip key={g} on={value.includes(g)} count={counts?.[g]} onClick={() => toggle(g)}>{genreName(g)}</ChoiceChip>)}
      </div>
      {shown.length === 0 && <p className="text-sm text-muted">{t("No genre or tag matches “{query}”.", { query: query.trim() })}</p>}
      {more > 0 && <p className="text-xs text-muted">{t("Search to find the others: {count}", { count: more })}</p>}
    </div>
  );
}
