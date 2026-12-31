import { useQuery } from "@tanstack/react-query";
import { BookOpen, Download, Search } from "lucide-react";
import { api, unwrap, type S } from "../../api/client";
import { usePushCommand, useRootFolders, useSeriesList } from "../../api/queries";
import type { RowAction } from "../../components/list/actions";
import { DataList, type TitleItem } from "../../components/list/DataList";
import { Badge, EmptyState } from "../../components/ui";
import { useDocumentTitle } from "../../lib/documentTitle";
import { date, dateTime, languageName, relative, sortLanguages } from "../../lib/format";
import { t } from "../../lib/i18n/core";
import type { FilterField } from "../../lib/listQuery";
import { useListView, type Column, type Grouping } from "../../lib/listView";
import { chapterState } from "../../lib/names";
import { useToast } from "../../lib/toast";
import { useQueryParam } from "../../lib/urlState";
import { useCurrentTitle, useServerList, useServerText } from "../../lib/useServerList";

type Chapter = S["WantedItem"];
type Title = S["WantedTitle"];

const chapters = (n: number) => (n === 1 ? t("1 chapter") : t("{count} chapters", { count: n.toLocaleString() }));
const releases = (n: number) => (n === 1 ? t("1 release") : t("{count} releases", { count: n.toLocaleString() }));
const none = (c: Chapter) => c.state === "missing" && c.releases === 0;
const stateText = (c: Chapter) => (none(c) ? t("No source has it") : c.state === "missing" ? t("Not downloaded") : capital(chapterState(c.state)));
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const ago = (at?: string | null) => (at ? relative(at) : "");

export function WantedPage() {
  const push = usePushCommand();
  const toast = useToast();
  const { data: libraries } = useRootFolders();
  const { data: series } = useSeriesList();
  const columns: Column<Chapter>[] = [
    { id: "chapter", label: t("Chapter"), text: (c) => t("Chapter {n}", { n: c.number }), sort: "server" },
    { id: "state", label: t("State"), text: stateText, cell: (c) => <Badge tone={c.state === "failed" ? "err" : none(c) ? "warn" : c.state === "missing" ? "default" : "info"}>{stateText(c)}</Badge>, sort: "server", badge: true, className: "whitespace-nowrap" },
    { id: "released", label: t("Released"), text: (c) => ago(c.releaseDate), cell: (c) => (c.releaseDate ? <span title={date(c.releaseDate)}>{relative(c.releaseDate)}</span> : null), sort: "server", desc: true, className: "whitespace-nowrap" },
    { id: "releases", label: t("Releases"), text: (c) => releases(c.releases), sort: "server", desc: true, className: "whitespace-nowrap" },
    { id: "name", label: t("Chapter title"), text: (c) => c.title, sort: "server", className: "max-w-xs truncate" },
    { id: "volume", label: t("Volume"), text: (c) => c.volume, sort: "server" },
    { id: "seen", label: t("First seen"), text: (c) => ago(c.firstSeenAt), cell: (c) => <span title={dateTime(c.firstSeenAt)}>{relative(c.firstSeenAt)}</span>, sort: "server", desc: true, className: "whitespace-nowrap" },
    { id: "changed", label: t("Last change"), text: (c) => ago(c.updatedAt), cell: (c) => <span title={dateTime(c.updatedAt)}>{relative(c.updatedAt)}</span>, sort: "server", desc: true, className: "whitespace-nowrap" },
    { id: "cleaned", label: t("Cleaned up"), text: (c) => ago(c.cleanedAt), sort: "server", desc: true, className: "whitespace-nowrap" },
  ];
  const groupings: Grouping<Chapter>[] = [
    { id: "title", label: t("Title"), key: (c) => String(c.seriesId), head: (c) => c.seriesTitle, coverOf: (c) => c.seriesId },
    { id: "state", label: t("State"), key: (c) => c.state, head: (c) => (c.state === "missing" ? t("Not downloaded") : capital(chapterState(c.state))) },
  ];
  const filters: FilterField<Chapter>[] = [
    { key: "releases", label: t("Releases"), kind: "number", hint: ">0" },
    { key: "state", label: t("State"), kind: "choice", options: ["missing", "queued", "downloading", "processing", "failed"].map((s) => ({ value: s, label: s === "missing" ? t("Not downloaded") : capital(chapterState(s)) })) },
    { key: "released", label: t("Released, days ago"), kind: "days", hint: "<30" },
    { key: "title", label: t("Title"), kind: "text" },
    { key: "chapter", label: t("Chapter"), kind: "number", hint: ">24 <35" },
    { key: "language", label: t("Language"), kind: "choice", options: sortLanguages((series ?? []).map((s) => s.language).filter(Boolean)).map((l) => ({ value: l, label: languageName(l) })) },
    { key: "library", label: t("Library"), kind: "choice", options: (libraries ?? []).map((l) => ({ value: l.name, label: l.name })) },
    { key: "name", label: t("Chapter title"), kind: "text" },
    { key: "seen", label: t("First seen, days ago"), kind: "days", hint: "<7" },
    { key: "cleaned", label: t("Cleaned up before"), kind: "choice", options: [{ value: "yes", label: t("Yes") }, { value: "no", label: t("No") }] },
  ];
  const view = useListView({ id: "wanted", columns, shown: ["state", "released", "releases"], groupings, group: ["title"], titles: true });
  const q = useServerText(view.text, filters) || undefined;
  const titlesOf = useQuery({
    queryKey: ["wanted", "titles", q],
    queryFn: async () => (await unwrap(api.GET("/api/v1/wanted/titles", { params: { query: { q } } }))) ?? [],
    placeholderData: (prev) => prev,
  });
  const [order, setOrder] = useQueryParam("order");
  const orders: { id: string; label: string; by?: (a: Title, b: Title) => number }[] = [
    { id: "", label: t("newest first") },
    { id: "title", label: t("title"), by: (a, b) => a.title.localeCompare(b.title) },
    { id: "count", label: t("most chapters"), by: (a, b) => b.count - a.count },
  ];
  const chosen = orders.find((o) => o.id === order) ?? orders[0];
  const ordered = chosen.by ? [...(titlesOf.data ?? [])].sort(chosen.by) : titlesOf.data ?? [];
  const found = ordered.reduce((n, x) => n + x.count, 0);
  const [current, choose] = useCurrentTitle(view, titlesOf.data && ordered.map((x) => String(x.seriesId)));
  const one = view.titlesLeft && ordered.some((x) => String(x.seriesId) === current) ? current : "";
  const loadKeys = async (text?: string, seriesId?: string) =>
    (await unwrap(api.GET("/api/v1/wanted/keys", { params: { query: { q: text, seriesId: seriesId ? Number(seriesId) : undefined } } })) ?? []).map((k) => ({ key: String(k.id), of: String(k.seriesId) }));
  const source = useServerList<Chapter>(view, {
    queryKey: ["wanted", one],
    load: (s) => unwrap(api.GET("/api/v1/wanted/missing", { params: { query: { ...s, seriesId: one ? Number(one) : undefined } } })),
    keys: (s) => loadKeys(s.q),
    filters,
    found: view.titlesLeft && titlesOf.data ? found : undefined,
    enabled: !view.titlesLeft || !!titlesOf.data || !!titlesOf.error,
  });
  useDocumentTitle(source.total ? `${t("Wanted")} (${source.total})` : t("Wanted"));

  /** search looks for chapters on their title's sources and downloads what it finds. */
  const search = (seriesId: number, ids: number[], label: string) => push.mutateAsync({ name: "SearchMissing", body: { seriesId, chapterIds: ids, explicit: true }, label });
  const searchMany = async (byTitle: Map<string, number[]>, done?: () => void) => {
    try {
      for (const [id, ids] of byTitle) await search(Number(id), ids, t("Searching {chapters} of {title}", { chapters: chapters(ids.length), title: ordered.find((x) => String(x.seriesId) === id)?.title ?? "" }));
      done?.();
    } catch {
      /* the command says what went wrong */
    }
  };
  const together = (rows: { key: string; of?: string }[]) => {
    const out = new Map<string, number[]>();
    for (const r of rows) out.set(r.of ?? "", [...(out.get(r.of ?? "") ?? []), Number(r.key)]);
    return out;
  };
  const openTitle = (id: number): RowAction => ({ label: t("Open title"), icon: <BookOpen />, to: `/series/${id}`, tap: true });
  const act = (c: Chapter): RowAction => {
    const label = c.releases ? t("Download") : t("Search");
    return { label, icon: c.releases ? <Download /> : <Search />, main: true, disabled: push.isPending || ["queued", "downloading", "processing"].includes(c.state), run: () => search(c.seriesId, [c.id], t("Searching ch. {number}", { number: c.number })) };
  };
  const without = (x: Title) => (x.noSource ? t("{count} without a source", { count: x.noSource }) : t("All have a source"));

  return (
    <DataList
      heading={t("Wanted")}
      view={view}
      source={source}
      rowKey={(c) => String(c.id)}
      rowTitle={(c) => String(c.seriesId)}
      seriesName={(c) => c.seriesTitle}
      coverOf={(c) => c.seriesId}
      label={t("Wanted")}
      count={chapters}
      filters={filters}
      placeholder={view.phone ? t("Find a title or chapter") : t("Search, or type a filter like {example}", { example: "chapter>20" })}
      actions={(c) => [act(c), openTitle(c.seriesId)]}
      pageActions={[{ label: t("Search for all"), icon: <Search />, main: true, primary: true, run: () => push.mutate({ name: "SearchMissing", label: t("Searching all missing chapters") }) }]}
      bulk={({ rows, clear }) => [{ label: t("Download"), icon: <Download />, run: () => searchMany(together(rows), clear) }]}
      titles={{
        items: ordered.map((x) => ({ id: String(x.seriesId), seriesId: x.seriesId, title: x.title, count: x.count, note: without(x) })),
        loading: titlesOf.isLoading,
        current: one,
        choose,
        summary: `${t("{count} titles", { count: ordered.length })}, ${chapters(found)}`,
        sort: { label: t("Sort: {order}", { order: chosen.label }), items: orders.map((o) => ({ label: capital(o.label), run: () => setOrder(o.id) })) },
        sub: (item) => [t("{count} missing", { count: item.count }), ordered.find((x) => String(x.seriesId) === item.id)?.noSource ? item.note : t("all have a source")].join(", "),
        actions: (item: TitleItem) => [
          { label: t("Download all"), icon: <Download />, main: true, disabled: push.isPending, run: () => loadKeys(source.search.q, item.id).then((rows) => searchMany(together(rows)), (e) => toast.fromError(e)) },
          openTitle(Number(item.id)),
        ],
        keys: (id) => loadKeys(source.search.q, id),
      }}
      empty={<EmptyState title={t("Nothing is missing")}>{t("Every monitored chapter is downloaded.")}</EmptyState>}
    />
  );
}
