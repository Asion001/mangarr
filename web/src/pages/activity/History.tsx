import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { api, unwrap, type History } from "../../api/client";
import { useSeriesList } from "../../api/queries";
import { Badge, Button, EmptyState, ErrorBox, Loading, PageHeader, Select, Switch, Table, Td, Th } from "../../components/ui";
import { bytes, dateTime } from "../../lib/format";
import { getLocale, t } from "../../lib/i18n/core";
import { how, Requester } from "../../lib/requester";
import { useListParam, useQueryParam } from "../../lib/urlState";
import { RequesterSelect, SearchBox, useHistoryFilters } from "./filters";

type Tone = "ok" | "warn" | "err" | "info" | "default" | "accent";
type Sort = "newest" | "oldest" | "series";

/** What each event is called, and its colour. */
function eventLabel(event: string): { name: string; tone: Tone } {
  switch (event) {
    case "imported": return { name: t("Downloaded"), tone: "ok" };
    case "upgraded": return { name: t("Upgraded"), tone: "info" };
    case "failed": return { name: t("Failed"), tone: "err" };
    case "blocklisted": return { name: t("Blocklisted"), tone: "err" };
    case "processed": return { name: t("Processed"), tone: "accent" };
    case "upscaled": return { name: t("Upscaled"), tone: "accent" };
    case "deleted": return { name: t("Removed"), tone: "warn" };
    case "cleaned": return { name: t("Cleaned up"), tone: "warn" };
    case "restored": return { name: t("Restored"), tone: "info" };
    case "moved": return { name: t("Moved"), tone: "info" };
    case "renamed": return { name: t("Renamed"), tone: "info" };
    case "progressRestored": return { name: t("Progress restored"), tone: "ok" };
    case "unparsed": return { name: t("Number not recognized"), tone: "warn" };
    case "grabbed": return { name: t("Queued"), tone: "default" };
    case "readAhead": return { name: t("Read ahead"), tone: "info" };
    case "found": return { name: t("Found"), tone: "default" };
  }
  return { name: event, tone: "default" };
}

// the steps on the way to a download; hidden until asked for
const steps = ["grabbed", "readAhead", "found"];
const kinds = {
  downloaded: ["imported", "upgraded"],
  failed: ["failed", "blocklisted"],
  processed: ["processed", "upscaled"],
  removed: ["deleted", "cleaned"],
  other: ["restored", "moved", "renamed", "progressRestored", "unparsed"],
};
type Kind = keyof typeof kinds;

/** details says what matters about an event in words. */
function details(h: History): string {
  const d = h.data ?? {};
  const reasons: Record<string, string> = { "file missing on disk": t("File missing on disk"), manual: t("Deleted by hand") };
  const size = Number(d.size) || 0;
  const before = Number(d.sizeOriginal) || 0;
  const processed = h.eventType === "processed" || h.eventType === "upscaled";
  return [
    d.error,
    d.reason && (reasons[d.reason] ?? d.reason),
    d.source,
    d.scanlator,
    d.from && d.to ? `${d.from} → ${d.to}` : "",
    processed && Number(d.pages) > 0 ? t("{count} pages", { count: d.pages }) : "",
    processed && before > 0 && size > 0 && before !== size ? `${bytes(before)} → ${bytes(size)}` : "",
  ].filter(Boolean).join(" · ");
}

/** days groups rows that follow each other by their day. */
function days(items: History[]) {
  const today = new Date().toDateString();
  const out: { key: string; name: string; items: History[] }[] = [];
  for (const h of items) {
    const at = new Date(h.createdAt);
    const key = at.toDateString();
    const last = out.at(-1);
    if (last?.key === key) last.items.push(h);
    else {
      const year = at.getFullYear() === new Date().getFullYear() ? undefined : "numeric" as const;
      out.push({ key, items: [h], name: key === today ? t("Today") : at.toLocaleDateString(getLocale(), { weekday: "long", day: "numeric", month: "long", year }) });
    }
  }
  return out;
}

export function HistoryPage() {
  const [pageParam, setPageParam] = useListParam("page", "1");
  const [q, setQ] = useQueryParam("q");
  const [kindParam, setKind] = useListParam("event");
  const [by, setBy] = useListParam("by");
  const [since, setSince] = useListParam("days");
  const [stepsParam, setSteps] = useListParam("steps");
  // one title's history, from the link on its page
  const [seriesParam, setSeries] = useListParam("series");
  const [sortParam, setSort] = useListParam("sort", "newest");
  const page = Math.max(1, Number(pageParam) || 1);
  const seriesId = Number(seriesParam) || undefined;
  const sort: Sort = sortParam === "oldest" || sortParam === "series" ? sortParam : "newest";
  const kind = kindParam in kinds ? (kindParam as Kind) : undefined;
  const everyStep = stepsParam === "all";
  const change = (set: (v: string) => void) => (v: string) => (set(v), setPageParam("1"));
  const { data: filters } = useHistoryFilters();
  const { data: series } = useSeriesList();
  const query = {
    page, pageSize: 50, sort, seriesId, q: q || undefined, requestedBy: by || undefined, days: Number(since) || undefined,
    eventType: kind && kinds[kind], skipType: everyStep || kind ? undefined : steps,
  };
  const { data, isLoading, error } = useQuery({
    queryKey: ["history", query],
    queryFn: () => unwrap(api.GET("/api/v1/history", { params: { query } })),
    placeholderData: (prev) => prev,
  });
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const filtered = !!(q || kind || by || since || seriesId);
  const clear = () => [setQ, setKind, setBy, setSince, setSeries].forEach((set) => change(set)(""));
  const kindNames: [Kind | "", string][] = [["", t("Everything")], ["downloaded", t("Downloaded")], ["failed", t("Failed")], ["processed", t("Processed")], ["removed", t("Removed")], ["other", t("Other")]];
  // by title the rows of one day are not together, so each shows its date
  const groups = data ? (sort === "series" ? [{ key: "all", name: "", items: data.items }] : days(data.items)) : [];
  const when = (h: History) => (sort === "series" ? dateTime(h.createdAt) : new Date(h.createdAt).toLocaleTimeString(getLocale(), { hour: "2-digit", minute: "2-digit" }));
  const seriesName = (h: History) => h.seriesTitle || t("Removed title");
  const what = (h: History) => (h.chapter ? t("Chapter {n}", { n: h.chapter }) : h.sourceTitle);
  return (
    <>
      <PageHeader title={t("History")} subtitle={t("What was downloaded, processed and removed")} />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <SearchBox value={q} onChange={change(setQ)} />
        <Select className="min-w-0 flex-1 sm:hidden" aria-label={t("What happened")} value={kind ?? ""} onChange={(e) => change(setKind)(e.target.value)}>
          {kindNames.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
        </Select>
        <RequesterSelect options={filters?.requesters} value={by} onChange={change(setBy)} />
        <Select className="hidden sm:block sm:w-auto" aria-label={t("Time")} value={since} onChange={(e) => change(setSince)(e.target.value)}>
          <option value="">{t("Any time")}</option>
          <option value="1">{t("Last 24 hours")}</option>
          <option value="7">{t("Last 7 days")}</option>
          <option value="30">{t("Last 30 days")}</option>
          <option value="365">{t("Last year")}</option>
        </Select>
        <Select className="hidden sm:block sm:w-auto" aria-label={t("Sort")} value={sort} onChange={(e) => change(setSort)(e.target.value)}>
          <option value="newest">{t("Newest first")}</option>
          <option value="oldest">{t("Oldest first")}</option>
          <option value="series">{t("By title")}</option>
        </Select>
        <span className="hidden sm:flex sm:items-center"><Switch checked={everyStep} onChange={(on) => change(setSteps)(on ? "all" : "")} label={t("Show every step")} /></span>
      </div>
      <div className={`mb-4 flex-wrap gap-2 ${seriesId ? "flex" : "hidden sm:flex"}`}>
        {kindNames.map(([value, name]) => (
          <button
            key={value}
            type="button"
            aria-pressed={(kind ?? "") === value}
            onClick={() => change(setKind)(value)}
            className={`hidden rounded-full border px-3 py-1 text-xs sm:block ${(kind ?? "") === value ? "border-accent bg-accent/15 text-fg" : "border-border text-muted hover:text-fg"}`}
          >{name}</button>
        ))}
        {seriesId && (
          <button type="button" onClick={() => change(setSeries)("")} title={t("Show every title")} className="rounded-full border border-accent bg-accent/15 px-3 py-1 text-xs text-fg">
            {t("Title: {name}", { name: series?.find((s) => s.id === seriesId)?.title ?? `#${seriesId}` })} ×
          </button>
        )}
      </div>
      {isLoading && <Loading />}
      {error && <ErrorBox error={error} />}
      {data && data.total === 0 && (
        <EmptyState title={filtered ? t("Nothing matches these filters") : t("Nothing happened yet")}>
          {filtered && <Button size="sm" onClick={clear}>{t("Clear filters")}</Button>}
        </EmptyState>
      )}
      {groups.map((group) => (
        <section key={group.key} className="mb-5">
          {group.name && <h2 className="mb-2 text-sm font-semibold">{group.name}</h2>}
          <ul className="flex flex-col gap-2 md:hidden">
            {group.items.map((h) => (
              <li key={h.id} className="rounded-lg border border-border bg-panel p-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <Link to={`/series/${h.seriesId}`} className="block truncate font-medium hover:text-accent-2">{seriesName(h)}</Link>
                    <div className="truncate text-sm text-muted">{what(h)}</div>
                  </div>
                  <span className="shrink-0 text-sm text-muted">{when(h)}</span>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
                  <Badge tone={eventLabel(h.eventType).tone}>{eventLabel(h.eventType).name}</Badge>
                  <span className="min-w-0 break-words"><Requester by={h.requestedBy} />{how(h.requestedBy) && `, ${how(h.requestedBy)}`}{details(h) && ` · ${details(h)}`}</span>
                </div>
              </li>
            ))}
          </ul>
          <div className="hidden md:block">
            <Table className="[&>table]:min-w-[52rem] [&>table]:table-fixed">
              <thead>
                <tr>
                  <Th className={sort === "series" ? "w-[17%]" : "w-[10%]"}>{t("Time")}</Th>
                  <Th className="w-[17%]">{t("What happened")}</Th>
                  <Th>{t("Title")}</Th>
                  <Th className="w-[27%]">{t("Details")}</Th>
                  <Th className="w-[17%]">{t("Requested by")}</Th>
                </tr>
              </thead>
              <tbody>
                {group.items.map((h) => (
                  <tr key={h.id}>
                    <Td className="text-muted"><time dateTime={h.createdAt} title={dateTime(h.createdAt)}>{when(h)}</time></Td>
                    <Td><Badge tone={eventLabel(h.eventType).tone}>{eventLabel(h.eventType).name}</Badge></Td>
                    <Td>
                      <Link to={`/series/${h.seriesId}`} className="font-medium hover:text-accent-2">{seriesName(h)}</Link>
                      <div className="truncate text-muted" title={h.sourceTitle || undefined}>{what(h)}</div>
                    </Td>
                    <Td className={`break-words ${h.eventType === "failed" ? "text-fg" : "text-muted"}`}><span className="line-clamp-3" title={details(h)}>{details(h)}</span></Td>
                    <Td>
                      <Requester by={h.requestedBy} />
                      {how(h.requestedBy) && <div className="text-xs text-muted">{how(h.requestedBy)}</div>}
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>
        </section>
      ))}
      {data && pages > 1 && (
        <div className="mt-3 flex items-center justify-end gap-2 text-sm">
          <Button size="sm" disabled={page <= 1} onClick={() => setPageParam(String(page - 1))}>{t("Previous")}</Button>
          <span className="text-muted">
            {page} / {pages}
          </span>
          <Button size="sm" disabled={page >= pages} onClick={() => setPageParam(String(page + 1))}>{t("Next")}</Button>
        </div>
      )}
    </>
  );
}
