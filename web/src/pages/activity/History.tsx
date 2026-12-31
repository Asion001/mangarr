import { BookOpen, Footprints } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { api, unwrap, type History } from "../../api/client";
import { useSeriesList } from "../../api/queries";
import { DataList, TitleLink } from "../../components/list/DataList";
import { Badge, EmptyState } from "../../components/ui";
import { useDocumentTitle } from "../../lib/documentTitle";
import { bytes, dateTime } from "../../lib/format";
import { getLocale, t } from "../../lib/i18n/core";
import { joinValues, parseQuery, type FilterField } from "../../lib/listQuery";
import { useListView, type Column, type Grouping } from "../../lib/listView";
import { how, Requester, requesterName } from "../../lib/requester";
import { useListParam } from "../../lib/urlState";
import { useOldFilters } from "../../lib/useOldFilters";
import { useServerList } from "../../lib/useServerList";

type Tone = "ok" | "warn" | "err" | "info" | "default";

/** What each event is called, and its color. */
const events = (): Record<string, { name: string; tone: Tone }> => ({
  imported: { name: t("Downloaded"), tone: "ok" },
  upgraded: { name: t("Upgraded"), tone: "info" },
  failed: { name: t("Failed"), tone: "err" },
  blocklisted: { name: t("Blocklisted"), tone: "err" },
  processed: { name: t("Processed"), tone: "info" },
  upscaled: { name: t("Upscaled"), tone: "info" },
  deleted: { name: t("Removed"), tone: "warn" },
  cleaned: { name: t("Cleaned up"), tone: "warn" },
  restored: { name: t("Restored"), tone: "info" },
  moved: { name: t("Moved"), tone: "info" },
  renamed: { name: t("Renamed"), tone: "info" },
  progressRestored: { name: t("Progress restored"), tone: "ok" },
  unparsed: { name: t("Number not recognized"), tone: "warn" },
  grabbed: { name: t("Queued"), tone: "default" },
  readAhead: { name: t("Read ahead"), tone: "info" },
  found: { name: t("Found"), tone: "default" },
});

// the steps on the way to a download; hidden until asked for
const steps = ["grabbed", "readAhead", "found"];
// what older links call them: ?event=removed
const kinds: Record<string, string[]> = {
  downloaded: ["imported", "upgraded"],
  failed: ["failed", "blocklisted"],
  processed: ["processed", "upscaled"],
  removed: ["deleted", "cleaned"],
  other: ["restored", "moved", "renamed", "progressRestored", "unparsed"],
};

const eventsCount = (n: number) => (n === 1 ? t("1 event") : t("{count} events", { count: n.toLocaleString() }));

const reason = (h: History) => {
  const d = h.data ?? {};
  const known: Record<string, string> = { "file missing on disk": t("File missing on disk"), manual: t("Deleted by hand") };
  return d.error || (d.reason ? known[d.reason] ?? d.reason : "");
};

/** details says what matters about an event in words. */
function details(h: History): string {
  const d = h.data ?? {};
  const size = Number(d.size) || 0;
  const before = Number(d.sizeOriginal) || 0;
  const processed = h.eventType === "processed" || h.eventType === "upscaled";
  return [
    reason(h),
    d.source,
    d.scanlator,
    d.from && d.to ? t("{from} to {to}", { from: d.from, to: d.to }) : "",
    processed && Number(d.pages) > 0 ? t("{count} pages", { count: d.pages }) : "",
    processed && before > 0 && size > 0 && before !== size ? t("{from} to {to}", { from: bytes(before), to: bytes(size) }) : size > 0 ? bytes(size) : "",
  ].filter(Boolean).join(", ");
}

/** dayName is an event's day: "Today", "Yesterday", "Monday, 21 December". */
function dayName(iso: string): string {
  const at = new Date(iso);
  const today = new Date();
  if (at.toDateString() === today.toDateString()) return t("Today");
  if (at.toDateString() === new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1).toDateString()) return t("Yesterday");
  const year = at.getFullYear() === today.getFullYear() ? undefined : "numeric" as const;
  return at.toLocaleDateString(getLocale(), { weekday: "long", day: "numeric", month: "long", year });
}

const clock = (iso: string) => new Date(iso).toLocaleTimeString(getLocale(), { hour: "2-digit", minute: "2-digit" });

export function HistoryPage() {
  const { data: known } = useQuery({ queryKey: ["history", "filters"], queryFn: () => unwrap(api.GET("/api/v1/history/filters")) });
  const { data: series } = useSeriesList();
  const [stepsParam, setSteps] = useListParam("steps");
  const names = events();
  const eventOf = (h: History) => names[h.eventType] ?? { name: h.eventType, tone: "default" as const };
  const hows = [
    { value: "manual", label: t("By hand") },
    { value: "reading", label: t("While reading") },
    { value: "request", label: t("By request") },
    { value: "apikey", label: t("API key") },
    { value: "auto", label: t("Automatic") },
  ];
  const text = (key: string) => (h: History) => h.data?.[key] ?? "";
  const size = (key: string) => (h: History) => (Number(h.data?.[key]) > 0 ? bytes(Number(h.data?.[key])) : "");
  const seriesName = (h: History) => h.seriesTitle || t("Removed title");
  const chapter = (h: History) => (h.chapter ? t("Chapter {n}", { n: h.chapter }) : h.sourceTitle);

  const filters: FilterField<History>[] = [
    { key: "event", label: t("What happened"), kind: "choice", options: Object.entries(names).map(([value, e]) => ({ value, label: e.name })) },
    { key: "days", label: t("Days ago"), kind: "days", hint: "<7" },
    { key: "by", label: t("Requested by"), kind: "choice", options: (known?.requesters ?? []).map((o) => ({ value: requesterName(o.by), label: requesterName(o.by), send: o.value })) },
    { key: "source", label: t("Source"), kind: "choice", options: (known?.sources ?? []).map((o) => ({ value: o.value, label: o.name })) },
    { key: "title", label: t("Title"), kind: "text" },
    { key: "chapter", label: t("Chapter"), kind: "number", hint: ">24 <35" },
    { key: "size", label: t("Size"), kind: "size", hint: ">20mb" },
    { key: "how", label: t("How it was requested"), kind: "choice", options: hows },
    { key: "upscaled", label: t("Upscaled"), kind: "choice", options: [{ value: "yes", label: t("Yes") }, { value: "no", label: t("No") }] },
    { key: "scanlator", label: t("Scanlator"), kind: "text" },
    { key: "error", label: t("Error"), kind: "text" },
    { key: "series", label: t("One title"), kind: "choice", options: (series ?? []).map((s) => ({ value: s.title, label: s.title, send: String(s.id) })) },
  ];
  useOldFilters(["event", "by", "days", "series"], (name, value) => {
    if (name === "event") return ["event", joinValues(kinds[value] ?? value.split(",").filter(Boolean), false)];
    if (name === "days") return ["days", value ? [`<${value}`] : []];
    // a name when it means this one alone; two editions can share it
    if (name === "series") {
      if (!series) return undefined;
      const title = series.find((s) => String(s.id) === value)?.title;
      return ["series", joinValues([title && series.filter((s) => s.title === title).length === 1 ? title : value], false)];
    }
    if (!known) return undefined;
    const who = known.requesters?.find((o) => o.value === value);
    return ["by", joinValues([who ? requesterName(who.by) : value].filter(Boolean), false)];
  });

  // the title column steps aside while rows stand under their titles
  const columns: Column<History>[] = [
    { id: "time", label: t("Time"), text: (h) => clock(h.createdAt), cell: (h) => <time dateTime={h.createdAt} title={dateTime(h.createdAt)} className="whitespace-nowrap font-normal text-muted">{byDay ? clock(h.createdAt) : dateTime(h.createdAt)}</time>, sort: "server", desc: true },
    { id: "event", label: t("What happened"), text: (h) => eventOf(h).name, cell: (h) => <Badge tone={eventOf(h).tone}>{eventOf(h).name}</Badge>, sort: "server", badge: true, className: "whitespace-nowrap" },
    { id: "title", label: t("Title"), text: seriesName, cell: (h) => <TitleLink id={h.seriesId}>{seriesName(h)}</TitleLink>, sort: "server", className: "max-w-xs truncate" },
    { id: "chapter", label: t("Chapter"), text: chapter, sort: "server", className: "text-fg" },
    { id: "details", label: t("Details"), text: details, cell: (h) => <span className="line-clamp-2 max-w-md break-words" title={details(h)}>{details(h)}</span>, tone: (h) => (h.eventType === "failed" ? "text-err" : undefined) },
    { id: "by", label: t("Requested by"), text: (h) => requesterName(h.requestedBy), cell: (h) => <><Requester by={h.requestedBy} />{how(h.requestedBy) && <span className="block text-xs text-muted">{how(h.requestedBy)}</span>}</>, sort: "server", className: "whitespace-nowrap" },
    { id: "how", label: t("How it was requested"), text: (h) => hows.find((x) => x.value === h.requestedBy?.via)?.label ?? "", sort: "server", className: "whitespace-nowrap" },
    { id: "release", label: t("Release name"), text: (h) => h.sourceTitle, sort: "server", className: "max-w-xs truncate" },
    { id: "source", label: t("Source"), text: text("source"), sort: "server", className: "whitespace-nowrap" },
    { id: "scanlator", label: t("Scanlator"), text: text("scanlator"), sort: "server" },
    { id: "size", label: t("Size"), text: size("size"), sort: "server", desc: true, right: true, className: "whitespace-nowrap" },
    { id: "sizeoriginal", label: t("Size as downloaded"), text: size("sizeOriginal"), sort: "server", desc: true, right: true, className: "whitespace-nowrap" },
    { id: "pages", label: t("Pages"), text: text("pages"), sort: "server", desc: true, right: true },
    { id: "upscaled", label: t("Upscaled"), text: (h) => (h.eventType === "upscaled" || h.data?.upscaled === "true" ? t("Yes") : ""), sort: "server", desc: true },
    { id: "file", label: t("File"), text: text("path"), sort: "server", className: "max-w-md break-all text-xs" },
    { id: "error", label: t("Error"), text: reason, sort: "server", className: "max-w-md text-xs text-err", tone: () => "text-err" },
  ];
  const groupings: Grouping<History>[] = [
    { id: "day", label: t("Day"), key: (h) => new Date(h.createdAt).toDateString(), head: (h) => dayName(h.createdAt), desc: true },
    { id: "title", label: t("Title"), key: (h) => String(h.seriesId), head: seriesName, coverOf: (h) => h.seriesId },
    { id: "event", label: t("What happened"), key: (h) => h.eventType, head: (h) => eventOf(h).name },
    { id: "by", label: t("Requested by"), key: (h) => requesterName(h.requestedBy), head: (h) => requesterName(h.requestedBy) },
    { id: "source", label: t("Source"), key: text("source"), head: (h) => h.data?.source || t("No source") },
  ];
  const view = useListView({ id: "history", columns, shown: ["event", "title", "chapter", "details", "by"], phoneShown: ["event", "chapter", "details", "by"], groupings, group: ["day", "title"], phoneGroup: ["day"], usual: "-time" });
  const byDay = view.groups.some((g) => g.id === "day");

  const everyStep = stepsParam === "all";
  const asksForEvents = parseQuery(view.text, filters).rules.some((r) => r.key === "event");
  const skipType = everyStep || asksForEvents ? undefined : steps;
  const source = useServerList<History>(view, {
    queryKey: ["history", everyStep, asksForEvents],
    load: (s) => unwrap(api.GET("/api/v1/history", { params: { query: { ...s, skipType, utcOffset: -new Date().getTimezoneOffset() } } })),
    keys: async () => [],
    filters,
  });
  useDocumentTitle(t("History"));

  return (
    <DataList
      view={view}
      source={source}
      rowKey={(h) => String(h.id)}
      seriesName={seriesName}
      coverOf={(h) => h.seriesId}
      label={t("History")}
      count={eventsCount}
      filters={filters}
      placeholder={view.phone ? t("Find a title or chapter") : t("Search, or type a filter like {example}", { example: "event=failed days<7" })}
      actions={(h) => (h.seriesId ? [{ label: t("Open title"), icon: <BookOpen />, to: `/series/${h.seriesId}`, tap: true }] : [])}
      pageActions={[{ label: everyStep ? t("Hide the steps in between") : t("Show every step"), icon: <Footprints />, run: () => setSteps(everyStep ? "" : "all") }]}
      empty={<EmptyState title={t("Nothing happened yet")} />}
    />
  );
}
