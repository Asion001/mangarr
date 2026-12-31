import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, Library, Search, Tags, X } from "lucide-react";
import { api, apiUrl, unwrap, type S } from "../../api/client";
import type { RowAction } from "../../components/list/actions";
import { DataList } from "../../components/list/DataList";
import { Badge, Button, EmptyState, Modal, Switch } from "../../components/ui";
import { bytes, dateTime, languageName, relative } from "../../lib/format";
import { label, t } from "../../lib/i18n/core";
import { distinct, type FilterField } from "../../lib/listQuery";
import { useListView, useLocalList, type Column, type Grouping } from "../../lib/listView";
import { MetadataSearch } from "../series/MetadataSearch";
import { SourceSearchModal } from "../series/SourceSearch";

type Entry = S["ImportEntryView"];
type Patch = S["ImportEntriesPatch"];

const states = [
  { value: "ready", label: "Ready" },
  { value: "review", label: "Needs review" },
  { value: "extension", label: "Needs extension" },
  { value: "library", label: "In library" },
  { value: "imported", label: "Imported" },
  { value: "failed", label: "Failed" },
] as const;

const stateTone = (s: string) =>
  s === "ready" || s === "imported" ? "ok" : s === "review" ? "warn" : s === "extension" ? "info" : s === "failed" ? "err" : s === "library" ? "accent" : "default";

const stateLabel = (s: string) => label(states.find((x) => x.value === s)?.label ?? s);

function howLabel(how: string, score?: number) {
  switch (how) {
    case "exact":
      return t("same source");
    case "rule":
      return t("converted link");
    case "path":
      return t("link checked");
    case "title":
      return t("title {pct}%", { pct: Math.round((score ?? 0) * 100) });
    case "tracker":
      return t("tracker id");
    case "lookup":
      return t("tracker id (converted)");
    case "manual":
      return t("picked");
  }
  return how;
}

const manga = (n: number) => t("{count} manga", { count: n.toLocaleString() });
const sourceName = (e: Entry) => e.source?.sourceName ?? "";
const started = (e: Entry) => e.readCount > 0 || !!e.data.readUpTo;

/** readText is how far the manga was read, as the backup or the account says. */
function readText(e: Entry) {
  const up = e.data.readUpTo;
  if (up) return (up.chapter >= 0 ? t("reached ch.") + " " + up.chapter : t("started")) + (up.page ? ", " + t("page") + " " + up.page : "");
  return e.chapterCount > 0 ? `${e.readCount}/${e.chapterCount} ${t("read")}` : "";
}

const copiedText = (e: Entry) => (e.copy ? t("{done} of {count}", { done: e.copy.done, count: e.copy.done + e.copy.waiting + e.copy.failed }) : "");

/** ImportEntries is the review of an import: what each manga was matched to, and which are imported. */
export function ImportEntries({ imp, busy, patch, finished, more }: { imp: S["ImportResource"]; busy: boolean; patch: (body: Patch) => Promise<void>; finished: boolean; /** more are the import's own actions, which a phone has in this list's menu */ more: RowAction[] }) {
  const [pickSource, setPickSource] = useState<Entry | null>(null);
  const [pickMeta, setPickMeta] = useState<Entry | null>(null);
  const entries = useQuery({
    queryKey: ["import-entries", imp.id],
    queryFn: async () => (await unwrap(api.GET("/api/v1/imports/{id}/entries", { params: { path: { id: imp.id }, query: { pageSize: 20000 } } }))).items ?? [],
  });
  // what failed is what a finished import still needs you for
  const rows = finished ? entries.data?.toSorted((a, b) => Number(b.state === "failed") - Number(a.state === "failed")) : entries.data;
  const { counts } = imp;
  const requests = imp.format === "requests";
  const mangarr = imp.format === "mangarr";
  const lists = (e: Entry) => e.data.categories ?? [];

  const columns: Column<Entry>[] = [
    {
      id: "title", label: imp.format === "account" ? t("Manga in the account") : requests ? t("Requests") : mangarr ? t("Titles on the other server") : t("Manga in the backup"), text: (e) => e.title, sort: (e) => e.title.toLowerCase(),
      cell: (e) => <>{e.title}<span className="block text-xs font-normal text-muted">{e.data.mangarr ? [languageName(e.data.mangarr.language ?? ""), t("sources: {count}", { count: e.data.mangarr.sources?.length ?? 0 })].filter(Boolean).join(", ") : e.data.sourceName || e.data.sourceId}{!e.data.favorite && <> <Badge>{t("history only")}</Badge></>}</span></>,
    },
    {
      id: "source", label: t("Source"), text: (e) => sourceName(e) || (e.extension ? e.extension.name : ""), sort: (e) => sourceName(e).toLowerCase(),
      cell: (e) => {
        const src = e.source;
        if (!src) return e.extension ? <span className="text-xs text-muted">{e.extension.name} ({languageName(e.extension.lang)}{t(") isn't installed")}</span> : null;
        return <span className="text-xs"><span className="block font-medium">{src.sourceName} <Badge tone={src.how === "title" && (src.score ?? 0) < 0.88 ? "warn" : "default"}>{howLabel(src.how, src.score)}</Badge></span>{src.title && src.title !== e.title && <span className="block text-muted">“{src.title}”</span>}</span>;
      },
    },
    {
      id: "metadata", label: t("Metadata"), text: (e) => e.metadata?.provider ?? (e.state === "library" ? "" : t("from the source")), sort: (e) => e.metadata?.provider,
      cell: (e) => e.metadata ? <span className="text-xs"><span className="block font-medium">{e.metadata.title || e.title}</span><span className="block text-muted">{e.metadata.provider}, {howLabel(e.metadata.how, e.metadata.score)}</span></span> : e.state === "library" ? null : <span className="text-xs text-muted">{t("from the source")}</span>,
    },
    { id: "read", label: t("Read"), text: readText, sort: (e) => Math.max(e.readCount, e.data.readUpTo?.chapter ?? 0), desc: true, className: "whitespace-nowrap" },
    {
      id: "lists", label: requests ? t("Asked by") : mangarr ? t("Library") : t("Lists"), text: (e) => lists(e).join(", "), sort: (e) => lists(e)[0]?.toLowerCase(),
      cell: (e) => lists(e).length ? <span className="flex flex-wrap gap-1">{lists(e).map((c) => <Badge key={c}>{c}</Badge>)}</span> : null,
    },
    {
      id: "state", label: t("Status"), text: (e) => stateLabel(e.state), sort: (e) => states.findIndex((s) => s.value === e.state), badge: true,
      cell: (e) => <><Badge tone={stateTone(e.state)}>{stateLabel(e.state)}</Badge>{e.message && !view.phone && <span className="mt-1 block max-w-xs text-xs text-muted">{e.message}</span>}</>,
    },
    { id: "message", label: t("Message"), text: (e) => e.message, sort: (e) => e.message, tone: (e) => (e.state === "failed" ? "text-err" : undefined) },
    // a phone row has no switch, so it says which manga stay out
    { id: "import", label: t("Import"), text: (e) => (e.selected || e.state === "imported" ? "" : t("Left out")), sort: (e) => (e.selected ? 0 : 1), alone: true },
    { id: "chapters", label: t("Chapters"), text: (e) => (e.chapterCount ? e.chapterCount.toLocaleString() : ""), sort: (e) => e.chapterCount, desc: true, right: true },
    { id: "lastRead", label: t("Last read"), text: (e) => (e.lastReadAt ? relative(e.lastReadAt) : ""), cell: (e) => (e.lastReadAt ? <span title={dateTime(e.lastReadAt)}>{relative(e.lastReadAt)}</span> : null), sort: (e) => e.lastReadAt, desc: true, className: "whitespace-nowrap" },
  ];
  if (mangarr)
    columns.push(
      { id: "files", label: t("Chapters there"), text: (e) => t("{done} of {count}", { done: e.files ?? 0, count: e.chapterCount }), sort: (e) => e.files ?? 0, desc: true, className: "whitespace-nowrap" },
      { id: "size", label: t("Size"), text: (e) => (e.filesSize ? bytes(e.filesSize) : ""), sort: (e) => e.filesSize ?? 0, desc: true, right: true, className: "whitespace-nowrap" },
      {
        id: "copied", label: t("Chapters copied"), text: copiedText, sort: (e) => e.copy?.done ?? -1, desc: true, className: "whitespace-nowrap",
        cell: (e) => <>{copiedText(e)}{!!e.copy?.failed && <span className="block text-xs text-warn">{t("{count} downloaded from the sources instead", { count: e.copy.failed })}</span>}</>,
      },
    );
  const shown = mangarr ? ["lists", "files", "size", "state", ...(imp.copy ? ["copied"] : [])] : ["source", "metadata", "read", "lists", "state"];
  const groupings: Grouping<Entry>[] = [
    { id: "state", label: t("Status"), key: (e) => e.state, head: (e) => stateLabel(e.state) },
    { id: "source", label: t("Source"), key: sourceName, head: (e) => sourceName(e) || t("No source") },
  ];
  const yesNo = [{ value: "yes", label: t("Yes") }, { value: "no", label: t("No") }];
  const filters: FilterField<Entry>[] = [
    { key: "status", label: t("Status"), kind: "choice", options: states.map((s) => ({ value: s.value, label: label(s.label) })), get: (e) => e.state },
    { key: "import", label: t("Import"), kind: "choice", options: yesNo, get: (e) => (e.selected ? "yes" : "no") },
    { key: "list", label: requests ? t("Asked by") : mangarr ? t("Library") : t("Lists"), kind: "choice", multi: true, options: distinct((rows ?? []).flatMap(lists)), get: lists },
    { key: "source", label: t("Source"), kind: "choice", options: [...distinct((rows ?? []).map(sourceName)), { value: "none", label: t("No source") }], get: (e) => sourceName(e) || "none" },
    { key: "started", label: t("Started reading"), kind: "choice", options: yesNo, get: (e) => (started(e) ? "yes" : "no") },
    { key: "title", label: t("Title"), kind: "text", get: (e) => e.title },
    { key: "read", label: t("Chapters read"), kind: "number", hint: ">10", get: (e) => Math.max(e.readCount, e.data.readUpTo?.chapter ?? 0) },
    { key: "chapters", label: t("Chapters"), kind: "number", hint: ">24", get: (e) => e.chapterCount },
  ];
  const view = useListView({ id: mangarr ? "import-titles" : "import-entries", columns, shown, phoneShown: mangarr ? ["import", "files", "size", "message", "state"] : ["import", "source", "read", "message", "state"], groupings });
  const source = useLocalList(view, { rows, rowKey: (e) => String(e.id), filters, loading: entries.isLoading, error: entries.error });

  const heading = finished ? t("Manga in this import") : t("Manga to import");
  const ids = (keys: string[]) => keys.map(Number);
  const actions = (e: Entry): RowAction[] => [
    ...(e.state === "review" && e.source ? [{ label: t("Accept"), icon: <Check />, main: true, disabled: busy, run: () => patch({ ids: [e.id], accept: true }) }] : []),
    ...(view.phone && e.state !== "imported" ? [{ label: e.selected ? t("Leave out") : t("Import it"), icon: e.selected ? <X /> : <Check />, disabled: busy, run: () => patch({ ids: [e.id], selected: !e.selected }) }] : []),
    ...(e.state !== "imported" ? [{ label: e.source ? t("Pick another source") : t("Pick source"), icon: <Search />, disabled: busy, tap: !e.seriesId, run: () => setPickSource(e) }] : []),
    ...(e.state !== "imported" && e.state !== "library" ? [{ label: e.metadata ? t("Pick other metadata") : t("Pick metadata"), icon: <Tags />, disabled: busy, run: () => setPickMeta(e) }] : []),
    ...(e.seriesId ? [{ label: t("Open series"), icon: <Library />, to: `/series/${e.seriesId}`, tap: true }] : []),
  ];

  return (
    <>
      <DataList
        view={view}
        source={source}
        rowKey={(e) => String(e.id)}
        label={heading}
        count={manga}
        section={{ title: heading, note: finished ? undefined : [t("{count} of {total} chosen", { count: (counts.selected ?? 0).toLocaleString(), total: (counts.all ?? 0).toLocaleString() }), (counts.review ?? 0) > 0 && t("{count} to review", { count: counts.review })].filter(Boolean).join(", ") }}
        filters={filters}
        fill={false}
        className="mt-5"
        // proxied (and resized) by the server: backup links are never hotlinked
        coverOf={(e) => apiUrl(`api/v1/imports/${e.importId}/entries/${e.id}/cover`, { v: e.source ? `${e.source.sourceId}:${e.source.url}` : "" })}
        lead={{ label: t("Import"), cell: (e) => <Switch checked={e.selected} disabled={busy || e.state === "imported"} onChange={(on) => void patch({ ids: [e.id], selected: on })} label={<span className="sr-only">{t("Import {title}", { title: e.title })}</span>} /> }}
        actions={actions}
        bulk={({ keys, clear }) => [
          { label: t("Import them"), icon: <Check />, main: true, disabled: busy, run: () => patch({ ids: ids(keys), selected: true }).then(clear) },
          { label: t("Leave out"), icon: <X />, main: true, disabled: busy, run: () => patch({ ids: ids(keys), selected: false }).then(clear) },
          { label: t("Accept suggestions"), icon: <Check />, main: true, disabled: busy, run: () => patch({ ids: ids(keys), accept: true }).then(clear) },
        ]}
        pageActions={[
          ...((counts.review ?? 0) > 0 ? [{ label: view.phone ? t("Accept all") : t("Accept all suggestions"), icon: <Check />, main: true, disabled: busy, run: () => patch({ filter: { state: "review" }, accept: true }) }] : []),
          ...(view.phone ? more : []),
        ]}
        empty={<EmptyState title={t("Nothing here.")} />}
      />
      {pickSource && (
        <SourceSearchModal
          title={t("Source for {title}", { title: pickSource.title })}
          initialQuery={pickSource.title}
          onClose={() => setPickSource(null)}
          onPick={(m, g) => {
            patch({
              ids: [pickSource.id],
              source: { moduleId: g.moduleId, sourceId: g.sourceId, sourceName: g.sourceName, lang: g.lang, url: m.url, title: m.title, thumbnailUrl: m.thumbnailUrl, how: "manual" },
            });
            setPickSource(null);
          }}
        />
      )}
      {pickMeta && (
        <Modal open title={t("Metadata for {title}", { title: pickMeta.title })} size="lg" onClose={() => setPickMeta(null)}>
          <MetadataSearch
            initialQuery={pickMeta.title}
            onPick={(c) => {
              patch({ ids: [pickMeta.id], metadata: { moduleId: c.moduleId, provider: c.provider, id: c.id, title: c.title, coverUrl: c.coverUrl, how: "manual" } });
              setPickMeta(null);
            }}
          />
          {pickMeta.metadata && (
            <Button
              className="mt-3"
              size="sm"
              onClick={() => {
                patch({ ids: [pickMeta.id], clearMetadata: true });
                setPickMeta(null);
              }}
            >{t("Add without metadata")}</Button>
          )}
        </Modal>
      )}
    </>
  );
}
