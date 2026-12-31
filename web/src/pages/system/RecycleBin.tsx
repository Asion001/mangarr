import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BookOpen, Clock, Download, FolderSearch, RotateCcw, Sparkles, SplitSquareHorizontal, Trash2 } from "lucide-react";
import { api, unwrap, type S } from "../../api/client";
import { useTasks } from "../../api/queries";
import type { RowAction } from "../../components/list/actions";
import { DataList, type TitleItem } from "../../components/list/DataList";
import { Badge, Button, Confirm, EmptyState, EnvLock, Input, Modal, Select } from "../../components/ui";
import { useDocumentTitle } from "../../lib/documentTitle";
import { bytes, date, dateTime, duration, relative } from "../../lib/format";
import { t } from "../../lib/i18n/core";
import type { FilterField } from "../../lib/listQuery";
import { useListView, type Column, type Grouping } from "../../lib/listView";
import { useToast } from "../../lib/toast";
import { useQueryParam } from "../../lib/urlState";
import { useCurrentTitle, useServerList, useServerText } from "../../lib/useServerList";
import { useSettingsDoc } from "../settings/useSettingsDoc";
import { RecycledDrawer, ReprocessModal } from "./RecycleDialogs";
import { REASONS, chapterText, daysLeft, downloadUrl, fileName, processingText, reasonLabel, reasonTone, startDownload, useRecycleActions, type DownloadVersion, type Recycled } from "./recycle";

type Media = { recycleBinDays: number } & Record<string, unknown>;
type Group = S["RecycleGroup"];

const keepChoices = [1, 3, 7, 14, 30, 90];

/** KeepFor edits Settings › Media › recycle bin retention in place. */
function KeepFor({ onClose }: { onClose: () => void }) {
  const doc = useSettingsDoc<Media>("media");
  const [picked, setPicked] = useState<string>();
  const [days, setDays] = useState<number>();
  const now = doc.value?.recycleBinDays ?? 0;
  const env = doc.lock("recycleBinDays");
  const choice = picked ?? (now === 0 || keepChoices.includes(now) ? String(now) : "custom");
  const next = choice === "custom" ? days ?? now : Number(choice);
  const save = async () => {
    if (doc.value) await doc.save({ ...doc.value, recycleBinDays: next });
    onClose();
  };
  return (
    <Modal
      open
      onClose={onClose}
      title={t("Keep recycled files for")}
      size="sm"
      footer={
        <>
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button variant="primary" loading={doc.saving} disabled={!doc.value || !!env || (choice === "custom" && next < 1)} onClick={() => void save()}>{t("Save")}</Button>
        </>
      }
    >
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Select aria-label={t("Keep recycled files for")} className="w-40" value={choice} disabled={!doc.value || !!env} onChange={(e) => setPicked(e.target.value)}>
          {keepChoices.map((d) => <option key={d} value={d}>{inDays(d)}</option>)}
          <option value="0">{t("Forever")}</option>
          <option value="custom">{t("Custom…")}</option>
        </Select>
        {choice === "custom" && <><Input type="number" min={1} className="w-24" aria-label={t("Days")} value={days ?? (now || "")} onChange={(e) => setDays(e.target.valueAsNumber || 0)} />{t("days")}</>}
        <EnvLock env={env} />
      </div>
    </Modal>
  );
}

const inDays = (n: number) => (n === 1 ? t("1 day") : t("{days} days", { days: n }));
const idOf = (x: { seriesId?: number; seriesTitle: string }) => `${x.seriesId ?? 0}:${x.seriesTitle}`;
const files = (n: number) => (n === 1 ? t("1 file") : t("{count} files", { count: n.toLocaleString() }));

export function RecycleBinPage() {
  const qc = useQueryClient();
  const toast = useToast();
  useDocumentTitle(t("Recycle bin"));
  const { restore, remove } = useRecycleActions();
  const { data: tasks } = useTasks();
  const paused = !!tasks?.find((x) => x.name === "Housekeeping")?.paused;
  const [open, setOpen] = useState<Recycled>();
  const [reprocess, setReprocess] = useState<Recycled[]>();
  const [keep, setKeep] = useState(false);
  const [confirm, setConfirm] = useState<{ ids?: number[]; done?: () => void }>();

  const purgeText = (at?: string | null) => {
    if (paused) return t("Paused");
    const left = daysLeft(at);
    return left === null ? t("Never") : left === 0 ? t("today") : relative(at);
  };
  const soon = (r: Recycled) => (paused || (daysLeft(r.purgeAt) ?? 99) <= 2 ? "text-warn" : undefined);
  const pagesNow = (r: Recycled) => (r.current && r.current.pageCount !== r.pageCount ? t("{count} pages, now {now}", { count: r.pageCount, now: r.current.pageCount }) : t("{count} pages", { count: r.pageCount }));
  const pagesNote = (r: Recycled) => (r.countChanged ? t("page count changed") : r.current ? t("also in the library") : t("not in the library"));

  const columns: Column<Recycled>[] = [
    { id: "chapter", label: t("Chapter"), text: chapterText, cell: (r) => <button type="button" title={r.originalRelativePath} className="text-left hover:text-accent-2" onClick={() => setOpen(r)}>{chapterText(r)}</button>, sort: "server" },
    { id: "why", label: t("Why it is here"), text: (r) => reasonLabel(r.reason), cell: (r) => <Badge tone={reasonTone(r.reason)}>{reasonLabel(r.reason)}</Badge>, sort: "server", badge: true, className: "whitespace-nowrap" },
    { id: "pages", label: t("Pages"), text: (r) => (r.kind === "folder" ? "" : pagesNow(r)), cell: (r) => (r.kind === "folder" ? null : <><div>{pagesNow(r)}</div><div className={r.countChanged ? "text-xs text-warn" : "text-xs text-muted"}>{pagesNote(r)}</div></>), sort: "server", desc: true, className: "whitespace-nowrap", tone: (r) => (r.countChanged ? "text-warn" : undefined) },
    { id: "size", label: t("Size"), text: (r) => bytes(r.size), sort: "server", desc: true, right: true, className: "whitespace-nowrap" },
    { id: "purged", label: t("Purged"), alone: true, text: (r) => (paused || !r.purgeAt ? "" : t("purged {when}", { when: purgeText(r.purgeAt) })), cell: (r) => <><div className={soon(r)} title={r.purgeAt ? dateTime(r.purgeAt) : undefined}>{purgeText(r.purgeAt)}</div><div className="text-xs text-muted" title={dateTime(r.recycledAt)}>{t("recycled {when}", { when: relative(r.recycledAt) })}</div></>, sort: "server", className: "whitespace-nowrap", tone: soon },
    { id: "recycled", label: t("Recycled"), text: (r) => relative(r.recycledAt), cell: (r) => <span title={dateTime(r.recycledAt)}>{relative(r.recycledAt)}</span>, sort: "server", desc: true, className: "whitespace-nowrap" },
    { id: "file", label: t("File name"), text: fileName, cell: (r) => <span className="block max-w-80 truncate text-xs text-muted" title={r.originalRelativePath}>{fileName(r)}</span>, sort: "server" },
    { id: "processing", label: t("Processing"), text: (r) => (r.kind === "folder" ? "" : processingText(r.file)), className: "whitespace-nowrap" },
    { id: "nowpages", label: t("Pages in library"), text: (r) => (r.current ? String(r.current.pageCount) : ""), sort: "server", desc: true, right: true },
    { id: "nowsize", label: t("Size in library"), text: (r) => (r.current ? bytes(r.current.size) : ""), sort: "server", desc: true, right: true, className: "whitespace-nowrap" },
    { id: "source", label: t("Source"), text: (r) => r.sourceName, sort: "server" },
    { id: "scanlator", label: t("Scanlator"), text: (r) => r.scanlator, sort: "server" },
    { id: "format", label: t("Format"), text: (r) => (r.file?.format ?? "").toUpperCase(), sort: "server" },
    { id: "width", label: t("Page width"), text: (r) => (r.file?.avgWidth ? `${r.file.avgWidth} px` : ""), sort: "server", desc: true, right: true, className: "whitespace-nowrap" },
    { id: "sizeoriginal", label: t("Size as downloaded"), text: (r) => (r.file?.sizeOriginal ? bytes(r.file.sizeOriginal) : ""), sort: "server", desc: true, right: true, className: "whitespace-nowrap" },
    { id: "model", label: t("Upscaler model"), text: (r) => r.file?.upscaleModel ?? "", sort: "server" },
    { id: "seconds", label: t("Processing time"), text: (r) => (r.file?.processSeconds ? duration(r.file.processSeconds * 1000) : ""), sort: "server", desc: true, right: true, className: "whitespace-nowrap" },
    { id: "profile", label: t("Profile"), text: (r) => r.profileName, sort: "server" },
    { id: "downloaded", label: t("Downloaded"), text: (r) => (r.file ? date(r.file.importedAt) : ""), sort: "server", desc: true, className: "whitespace-nowrap" },
    { id: "library", label: t("Library"), text: (r) => r.library ?? "", sort: "server" },
    { id: "folder", label: t("Folder"), text: (r) => r.recycledPath, className: "max-w-80 truncate font-mono text-xs text-muted" },
    { id: "checksum", label: t("Checksum"), text: (r) => r.sha256, className: "max-w-40 truncate font-mono text-xs text-muted" },
  ];
  const groupings: Grouping<Recycled>[] = [
    { id: "title", label: t("Title"), key: idOf, head: (r) => r.seriesTitle || t("Unknown series"), coverOf: (r) => r.seriesId },
    { id: "why", label: t("Why it is here"), key: (r) => r.reason, head: (r) => reasonLabel(r.reason) },
    { id: "source", label: t("Source"), key: (r) => r.sourceName, head: (r) => r.sourceName || t("No source") },
    { id: "library", label: t("Library"), key: (r) => r.library ?? "", head: (r) => r.library || t("No library") },
  ];
  const yesNo = [{ value: "yes", label: t("Yes") }, { value: "no", label: t("No") }];
  const filters: FilterField<Recycled>[] = [
    { key: "why", label: t("Why it is here"), kind: "choice", options: REASONS.map((r) => ({ value: r, label: reasonLabel(r) })) },
    { key: "purged", label: t("Purged in, days"), kind: "days", hint: "<2" },
    { key: "recycled", label: t("Recycled, days ago"), kind: "days", hint: "<7" },
    { key: "changed", label: t("Page count changed"), kind: "choice", options: yesNo },
    { key: "size", label: t("Size"), kind: "size", hint: ">20mb" },
    { key: "title", label: t("Title"), kind: "text" },
    { key: "chapter", label: t("Chapter"), kind: "number", hint: ">24 <35" },
    { key: "inlibrary", label: t("Also in the library"), kind: "choice", options: yesNo },
    { key: "pages", label: t("Pages"), kind: "number", hint: "<10" },
    { key: "source", label: t("Source"), kind: "text" },
    { key: "scanlator", label: t("Scanlator"), kind: "text" },
    { key: "format", label: t("Format"), kind: "choice", options: ["jpeg", "png", "webp", "avif", "jxl"].map((f) => ({ value: f, label: f.toUpperCase() })) },
    { key: "upscaled", label: t("Upscaled"), kind: "choice", options: yesNo },
    { key: "profile", label: t("Profile"), kind: "text" },
    { key: "library", label: t("Library"), kind: "text" },
    { key: "file", label: t("File name"), kind: "text" },
  ];
  const view = useListView({ id: "recycle-bin", columns, shown: ["why", "pages", "size", "purged"], phoneShown: ["why", "pages", "size", "purged"], groupings, group: ["title"], titles: true });

  const q = useServerText(view.text, filters) || undefined;
  const titlesOf = useQuery({
    queryKey: ["recycle-bin", "titles", q],
    queryFn: () => unwrap(api.GET("/api/v1/recycle-bin", { params: { query: { q, page: 1, pageSize: 1 } } })),
    placeholderData: (prev) => prev,
  });
  const [order, setOrder] = useQueryParam("order");
  const orders: { id: string; label: string; by: (a: Group, b: Group) => number }[] = [
    { id: "", label: t("newest first"), by: (a, b) => Date.parse(b.newest) - Date.parse(a.newest) },
    { id: "title", label: t("title"), by: (a, b) => a.seriesTitle.localeCompare(b.seriesTitle) },
    { id: "purged", label: t("purged soonest"), by: (a, b) => Date.parse(a.oldest) - Date.parse(b.oldest) },
    { id: "size", label: t("largest first"), by: (a, b) => b.size - a.size },
    { id: "count", label: t("most files"), by: (a, b) => b.count - a.count },
  ];
  const chosen = orders.find((o) => o.id === order) ?? orders[0];
  const groups = [...(titlesOf.data?.groups ?? [])].sort(chosen.by);
  const byId = new Map(groups.map((g) => [idOf(g), g]));
  const [current, choose] = useCurrentTitle(view, titlesOf.data && groups.map(idOf));
  const one = view.titlesLeft ? byId.get(current) : undefined;
  const ofTitle = (g?: Group) => (g ? { series: g.seriesId ?? 0, title: g.seriesTitle, byTitle: true } : {});
  const loadKeys = async (text?: string, g?: Group) =>
    (await unwrap(api.GET("/api/v1/recycle-bin/keys", { params: { query: { q: text, ...ofTitle(g) } } })) ?? []).map((k) => ({ key: String(k.id), of: idOf(k) }));
  const source = useServerList<Recycled>(view, {
    queryKey: ["recycle-bin", one ? idOf(one) : ""],
    load: (s) => unwrap(api.GET("/api/v1/recycle-bin", { params: { query: { ...s, ...ofTitle(one) } } })),
    keys: (s) => loadKeys(s.q),
    filters,
    found: view.titlesLeft ? titlesOf.data?.total : undefined,
    enabled: !view.titlesLeft || !!titlesOf.data || !!titlesOf.error,
  });

  const rescan = useMutation({
    mutationFn: () => unwrap(api.POST("/api/v1/recycle-bin/rescan")),
    onSuccess: (r) => toast.success(r.indexed ? t("Found {count} new files", { count: r.indexed }) : t("No new files found")),
    onError: (e) => toast.fromError(e, t("Could not rescan")),
    onSettled: () => qc.invalidateQueries({ queryKey: ["recycle-bin"] }),
  });
  const attempt = (fn: () => Promise<unknown>) => () => fn().catch((e) => toast.fromError(e));
  /** redo opens the reprocess dialog for files that may not be loaded yet. */
  const redo = (ids: number[]) => attempt(async () => {
    const found: Recycled[] = [];
    for (let i = 0; i < ids.length; i += 100) {
      const page = await unwrap(api.GET("/api/v1/recycle-bin", { params: { query: { ids: ids.slice(i, i + 100), page: 1, pageSize: 100 } } }));
      found.push(...(page.items ?? []));
    }
    const usable = found.filter((r) => r.kind === "file" && r.chapterId);
    if (usable.length) setReprocess(usable);
    else toast.info(t("None of these files belongs to a chapter, so there is nothing to reprocess."));
  });
  const fetchFiles = (ids: number[], version: DownloadVersion) => () => startDownload(downloadUrl({ ids }, version));

  const rowActions = (r: Recycled): RowAction[] => {
    const isChapter = r.kind === "file" && !!r.chapterId;
    return [
      ...(isChapter || r.kind === "folder" ? [{ label: t("Restore"), icon: <RotateCcw />, main: true, disabled: restore.isPending, run: () => restore.mutate([r.id]) }] : []),
      { label: r.kind === "file" ? t("Compare versions") : t("Details"), icon: <SplitSquareHorizontal />, run: () => setOpen(r), tap: true },
      ...(isChapter ? [{ label: t("Reprocess from this…"), icon: <Sparkles />, run: () => setReprocess([r]) }] : []),
      { label: t("Download the old file"), icon: <Download />, href: downloadUrl({ ids: [r.id] }) },
      ...(r.current ? [{ label: t("Download the new file"), icon: <Download />, href: downloadUrl({ ids: [r.id] }, "current") }] : []),
      ...(r.seriesId ? [{ label: t("Open title"), icon: <BookOpen />, to: `/series/${r.seriesId}` }] : []),
      { label: t("Delete now"), icon: <Trash2 />, danger: true, run: () => setConfirm({ ids: [r.id] }) },
    ];
  };
  const titleActions = (item: TitleItem): RowAction[] => {
    const g = byId.get(item.id);
    if (!g) return [];
    const what = { seriesId: g.seriesId, title: g.seriesTitle, q: source.search.q };
    const ids = async () => (await loadKeys(source.search.q, g)).map((k) => Number(k.key));
    return [
      { label: t("Old files"), icon: <Download />, main: true, href: downloadUrl(what) },
      ...(g.current ? [{ label: t("New files"), icon: <Download />, main: true, href: downloadUrl(what, "current") }] : []),
      { label: t("Restore all"), icon: <RotateCcw />, main: true, disabled: restore.isPending, run: attempt(async () => restore.mutate(await ids())) },
      { label: t("Reprocess all…"), icon: <Sparkles />, run: attempt(async () => redo(await ids())()) },
      ...(g.seriesId ? [{ label: t("Open title"), icon: <BookOpen />, to: `/series/${g.seriesId}` }] : []),
      { label: t("Delete all now"), icon: <Trash2 />, danger: true, run: attempt(async () => setConfirm({ ids: await ids() })) },
    ];
  };
  const pageActions: RowAction[] = [
    { label: t("Keep files for…"), icon: <Clock />, run: () => setKeep(true) },
    { label: t("Rescan folder"), icon: <FolderSearch />, disabled: rescan.isPending, run: () => rescan.mutate() },
    { label: t("Empty recycle bin"), icon: <Trash2 />, danger: true, disabled: !source.total, run: () => setConfirm({}) },
  ];

  return (
    <>
      {paused && <p role="status" className="mb-3 text-sm text-warn">{t("Housekeeping is paused, so nothing is purged.")}</p>}
      <DataList
        view={view}
        source={source}
        rowKey={(r) => String(r.id)}
        rowTitle={idOf}
        seriesName={(r) => r.seriesTitle || t("Unknown series")}
        coverOf={(r) => r.seriesId}
        label={t("Recycle bin")}
        count={files}
        filters={filters}
        placeholder={view.phone ? t("Find a title or chapter") : t("Search, or type a filter like {example}", { example: "why=deleted size>20mb" })}
        actions={rowActions}
        pageActions={pageActions}
        bulk={({ keys, clear }) => {
          const ids = keys.map(Number);
          const many = ids.length > 500; // more than fit in one archive
          return [
            { label: t("Restore"), icon: <RotateCcw />, disabled: restore.isPending, run: () => restore.mutate(ids, { onSuccess: clear }) },
            { label: t("Reprocess…"), icon: <Sparkles />, run: redo(ids) },
            { label: t("Download"), icon: <Download />, disabled: many, items: [
              { label: t("Old files, from the recycle bin"), icon: <Download />, disabled: many, run: fetchFiles(ids, "recycled") },
              { label: t("New files, from the library"), icon: <Download />, disabled: many, run: fetchFiles(ids, "current") },
              { label: t("Old and new files"), icon: <Download />, disabled: many, run: fetchFiles(ids, "both") },
            ] },
            { label: t("Delete now"), icon: <Trash2 />, danger: true, run: () => setConfirm({ ids, done: clear }) },
          ];
        }}
        titles={{
          items: groups.map((g) => ({ id: idOf(g), seriesId: g.seriesId, title: g.seriesTitle || t("Unknown series"), count: g.count, note: [bytes(g.size), g.purgeAt && !paused && t("next purge {when}", { when: purgeText(g.purgeAt) })].filter(Boolean).join(", ") })),
          loading: titlesOf.isLoading,
          current: one ? idOf(one) : "",
          choose,
          summary: `${t("{count} titles", { count: groups.length })}, ${files(titlesOf.data?.total ?? 0)}`,
          sort: { label: t("Sort: {order}", { order: chosen.label }), items: orders.map((o) => ({ label: o.label.charAt(0).toUpperCase() + o.label.slice(1), run: () => setOrder(o.id) })) },
          sub: (item) => [files(item.count), item.note].filter(Boolean).join(", "),
          actions: titleActions,
          keys: (id) => loadKeys(source.search.q, byId.get(id)),
        }}
        empty={<EmptyState title={t("The recycle bin is empty")}>{t("Files replaced by upgrades or reprocessing, cleaned up or deleted land here, so you can put them back.")}</EmptyState>}
      />
      {open && <RecycledDrawer item={open} housekeepingPaused={paused} onClose={() => setOpen(undefined)} onReprocess={(r) => (setOpen(undefined), setReprocess([r]))} />}
      {reprocess && <ReprocessModal items={reprocess} onClose={() => setReprocess(undefined)} />}
      {keep && <KeepFor onClose={() => setKeep(false)} />}
      <Confirm
        open={!!confirm}
        title={!confirm?.ids ? t("Empty the recycle bin?") : confirm.ids.length === 1 ? t("Delete this file now?") : t("Delete {count} files now?", { count: confirm.ids.length })}
        message={!confirm?.ids ? t("Every file in the recycle bin is removed from disk. This can't be undone.") : confirm.ids.length === 1 ? t("It is removed from disk and can't be restored.") : t("They are removed from disk and can't be restored.")}
        confirmLabel={confirm?.ids ? t("Delete now") : t("Empty recycle bin")}
        danger
        loading={remove.isPending}
        onClose={() => setConfirm(undefined)}
        onConfirm={() => remove.mutate(confirm?.ids ? { ids: confirm.ids } : { all: true }, { onSuccess: () => (confirm?.done?.(), setConfirm(undefined)) })}
      />
    </>
  );
}
