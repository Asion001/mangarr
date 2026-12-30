import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowDownToLine, Download, Eye, EyeOff, RotateCcw, Smartphone, Star, StarOff, Trash2 } from "lucide-react";
import clsx from "clsx";
import { api, unwrap, type Chapter, type S } from "../../api/client";
import { useChapters, useQueue } from "../../api/queries";
import { DataList, type Selection } from "../../components/list/DataList";
import type { RowAction } from "../../components/list/actions";
import { useOfflineReady, useSaveChapter, useSaveNext } from "../../components/OnDevice";
import { Confirm, ErrorBox, Loading } from "../../components/ui";
import { useAccount } from "../../lib/account";
import { bytes, date } from "../../lib/format";
import { t } from "../../lib/i18n/core";
import type { FilterField } from "../../lib/listQuery";
import { useDevice, useListView, useLocalList, type Column, type Grouping } from "../../lib/listView";
import { useReachable } from "../../lib/offline/connection";
import { queueSave, removeChapter, saving, useSavedChapters } from "../../lib/offline/store";
import { scrollToTop } from "../../lib/scroll";
import { useToast } from "../../lib/toast";
import { useUIOption } from "../../lib/uiPreferences";
import { RecycledDrawer, ReprocessModal, VersionsModal } from "../system/RecycleDialogs";
import type { Recycled } from "../system/recycle";
import { chapterActions, ChapterName, deletableFile, fileKind, FileSize, FileState, fileWords, isRead, readable, ReadingState, readingWords, sourceOf } from "./chapterCells";
import { ChapterDetails } from "./ChapterDetails";
import { DecisionModal } from "./ChapterDecision";
import { OtherLanguageChapters } from "./OtherLanguageChapters";
import { useChapterActions, type QueueAction } from "./useChapterActions";

const keyOf = (c: Chapter) => String(c.id);
const problemOf = (c: Chapter) => (c.file?.processState === "failed" ? c.file.processError : fileKind(c) === "failed" ? c.job?.error : "") ?? "";
const daysAgo = (at?: string) => (at ? (Date.now() - Date.parse(at)) / 86_400_000 : null);

/**
 * ChaptersTable is a title's chapters. Reading shows what to read and how far
 * you are; managing shows the files, where they come from and what is wrong.
 * nextChapterId is the chapter to read next: the one tinted row.
 */
export function ChaptersTable({ seriesId, seriesTitle, manage = true, nextChapterId, editions = [] }: { seriesId: number; seriesTitle?: string; manage?: boolean; nextChapterId?: number; editions?: S["EditionSummary"][] }) {
  const { data, isLoading, error } = useChapters(seriesId);
  const borrow = useUIOption("otherLanguageChapters", true) && editions.length > 1;
  // same query as the sidebar's queue count, so no extra request
  const queuePaused = !!useQueue({ pageSize: 1 }, manage).data?.state?.paused;
  const { isAdmin, can } = useAccount();
  const toast = useToast();
  // deleting files and handling the queue are permissions of their own
  const deletes = can("library.delete");
  const queues = can("queue.manage");
  // earlier versions of chapters, from the recycle bin (admins only)
  const { data: recycled } = useQuery({
    queryKey: ["recycle-bin", "series", seriesId],
    queryFn: () => unwrap(api.GET("/api/v1/recycle-bin", { params: { query: { series: seriesId, pageSize: 200 } } })),
    enabled: manage && isAdmin,
  });
  const versions = useMemo(() => {
    const out = new Map<number, number>();
    for (const r of recycled?.items ?? []) if (r.chapterId && r.kind === "file") out.set(r.chapterId, (out.get(r.chapterId) ?? 0) + 1);
    return out;
  }, [recycled]);
  const [versionsOf, setVersionsOf] = useState<Chapter | null>(null);
  const [compare, setCompare] = useState<Recycled | null>(null);
  const [reprocessFrom, setReprocessFrom] = useState<Recycled | null>(null);
  const [explain, setExplain] = useState<Chapter | null>(null);
  const [details, setDetails] = useState<Chapter | null>(null);
  const [deleteIds, setDeleteIds] = useState<number[]>([]);
  const [deleting, setDeleting] = useState(false);
  const afterDelete = useRef<() => void>(undefined);
  const { monitor, search, restore, mark, markMany, queueAction, queueBulk, process, deleteFiles } = useChapterActions(seriesId);

  // offline, only what this device has saved can be read: the rest waits for the server
  const reachable = useReachable();
  const saved = useSavedChapters();
  const canSave = useOfflineReady();
  const saveOne = useSaveChapter();
  const [showAll, setShowAll] = useState(false);
  const anySaved = Object.keys(saved).length > 0;
  const offlineOnly = !reachable && !showAll && anySaved;
  const rows = useMemo(() => (offlineOnly ? data?.filter((c) => saved[c.id]) : data) ?? undefined, [data, offlineOnly, saved]);

  const phone = useDevice() === "phone";
  const name: Column<Chapter> = {
    id: "chapter",
    label: t("Chapter"),
    text: (c) => t("Chapter {number}", { number: c.number }),
    cell: (c) => (
      <span className="flex items-center gap-2.5">
        {manage && (
          <button type="button" aria-pressed={c.monitored} aria-label={`${c.monitored ? t("Stop monitoring") : t("Monitor")}: ${c.number}`} title={c.monitored ? t("Stop monitoring") : t("Monitor")} onClick={() => void monitor([c.id], !c.monitored)} className={clsx("inline-flex size-7 shrink-0 items-center justify-center rounded-md hover:bg-panel-2", c.monitored ? "text-accent-2" : "text-muted")}>
            <Star className="size-4" fill={c.monitored ? "currentColor" : "none"} />
          </button>
        )}
        <ChapterName chapter={c} faint={manage ? !c.monitored : isRead(c)} />
      </span>
    ),
    sort: (c) => c.numberSort,
    desc: true,
    className: "w-2/5",
  };
  const title: Column<Chapter> = { id: "title", label: t("Title"), text: (c) => c.title ?? "", sort: (c) => c.title, className: "max-w-80 truncate" };
  const released: Column<Chapter> = { id: "released", label: t("Released"), text: (c) => (c.releaseDate ? date(c.releaseDate) : ""), sort: (c) => (c.releaseDate ? Date.parse(c.releaseDate) : null), desc: true, className: "whitespace-nowrap text-muted" };
  const progress: Column<Chapter> = { id: "progress", label: t("Progress"), text: readingWords, cell: (c) => <ReadingState chapter={c} />, sort: (c) => (isRead(c) ? 1e6 : c.readBy[0]?.page ?? 0), desc: true, badge: !manage };
  const columns: Column<Chapter>[] = manage
    ? [
        name,
        { id: "status", label: t("Status"), text: fileWords, cell: (c) => <FileState chapter={c} queuePaused={queuePaused} short={phone} />, sort: fileWords, badge: true, tone: (c) => (fileKind(c) === "failed" ? "text-err" : undefined) },
        { id: "size", label: t("File"), text: (c) => (c.file ? t("{size}, {count} pages", { size: bytes(c.file.size), count: c.file.pageCount }) : ""), cell: (c) => <FileSize chapter={c} />, sort: (c) => c.file?.size, desc: true, className: "whitespace-nowrap" },
        { id: "source", label: t("Source"), text: sourceOf, sort: sourceOf, className: "max-w-56 truncate" },
        released,
        title,
        progress,
        { id: "problem", label: t("Problem"), text: problemOf, className: "max-w-80 truncate text-xs text-err", tone: () => "text-err" },
      ]
    : [name, released, progress, title];
  const kinds = [
    { value: "downloaded", label: t("Downloaded") },
    { value: "missing", label: t("Not downloaded") },
    { value: "queued", label: t("In the queue") },
    { value: "failed", label: t("Failed") },
    { value: "unavailable", label: t("No source has it") },
    { value: "deleted", label: t("Deleted") },
  ];
  const chapterFilter: FilterField<Chapter> = { key: "chapter", label: t("Chapter"), kind: "number", hint: ">20 <40", get: (c) => c.numberSort };
  const readFilter: FilterField<Chapter> = { key: "progress", label: t("Progress"), kind: "choice", options: [{ value: "unread", label: t("Unread") }, { value: "started", label: t("Started") }, { value: "read", label: t("Read") }, { value: "new", label: t("New") }], multi: true, get: (c) => [isRead(c) ? "read" : c.readBy.some((r) => r.page > 0) ? "started" : "unread", ...(c.new ? ["new"] : [])] };
  const statusFilter: FilterField<Chapter> = { key: "status", label: t("Status"), kind: "choice", options: kinds, get: fileKind };
  const rest: FilterField<Chapter>[] = [
    { key: "days", label: t("Days ago"), kind: "days", get: (c) => daysAgo(c.releaseDate) },
    { key: "title", label: t("Title"), kind: "text", get: (c) => c.title },
  ];
  const sources = useMemo(() => [...new Set((data ?? []).map(sourceOf).filter(Boolean))].sort((a, b) => a.localeCompare(b)).map((value) => ({ value, label: value })), [data]);
  const filters: FilterField<Chapter>[] = manage
    ? [
        chapterFilter,
        statusFilter,
        { key: "source", label: t("Source"), kind: "choice", options: sources, get: sourceOf },
        { key: "size", label: t("Size"), kind: "size", get: (c) => c.file?.size },
        readFilter,
        { key: "pages", label: t("Pages"), kind: "number", get: (c) => c.file?.pageCount },
        { key: "monitored", label: t("Monitored"), kind: "choice", options: [{ value: "yes", label: t("Yes") }, { value: "no", label: t("No") }], get: (c) => (c.monitored ? "yes" : "no") },
        ...rest,
      ]
    : [chapterFilter, readFilter, ...rest];
  const groupings: Grouping<Chapter>[] = [
    { id: "volume", label: t("Volume"), key: (c) => c.volume ?? "", order: (c) => Number(c.volume) || 0, desc: true, head: (c) => (c.volume ? t("Volume {volume}", { volume: c.volume }) : t("No volume")) },
    ...(manage
      ? [
          { id: "status", label: t("Status"), key: fileKind, head: (c: Chapter) => kinds.find((k) => k.value === fileKind(c))!.label },
          { id: "source", label: t("Source"), key: sourceOf, head: (c: Chapter) => sourceOf(c) || t("No source") },
        ]
      : []),
  ];
  const view = useListView({
    id: manage ? "chapters-manage" : "chapters",
    columns,
    shown: manage ? ["status", "size", "source", "released"] : ["released", "progress"],
    phoneShown: manage ? ["status", "size", "source", "problem"] : ["title", "progress"],
    groupings,
    usual: "-chapter",
  });
  const source = useLocalList(view, { rows, rowKey: keyOf, filters, words: (c) => `${c.number} ${c.title ?? ""} ${sourceOf(c)}`, loading: isLoading, error });

  // the table opens on the page with the chapter to read next; the title page itself stays at its top
  const nextKey = nextChapterId && rows?.some((c) => c.id === nextChapterId) ? String(nextChapterId) : undefined;
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current || !nextKey) return;
    opened.current = true;
    if (!view.endless && !view.text) source.reveal?.(nextKey);
  }, [nextKey]);
  const [focus, setFocus] = useState<string>();
  const [going, setGoing] = useState(0);
  const goToNext = () => {
    view.setText("");
    setFocus(nextKey);
    setGoing((n) => n + 1);
  };
  const shown = source.rows.some((c) => keyOf(c) === focus);
  useEffect(() => {
    if (!going || !focus) return;
    if (!shown) return source.reveal?.(focus);
    document.querySelector(`[data-row="${focus}"]`)?.scrollIntoView({ block: "center" });
  }, [going, shown, focus]);

  // another page starts at the top of the list
  const top = useRef<HTMLElement>(null);
  const turnPage: typeof view.setPage = (page) => {
    view.setPage(page);
    requestAnimationFrame(() => top.current && scrollToTop(top.current));
  };

  const byKey = useMemo(() => new Map((data ?? []).map((c) => [keyOf(c), c])), [data]);
  const queued = (list: Chapter[]) => list.filter(readable).sort((a, b) => a.numberSort - b.numberSort || a.id - b.id).map((c) => ({ id: c.id, seriesId: c.seriesId, seriesTitle, number: c.number }));
  const saveNext = useSaveNext(queued((data ?? []).filter((c) => !isRead(c))), queued(data ?? []));
  const nextRow = nextKey ? byKey.get(nextKey) : undefined;
  const pageActions: RowAction[] = [
    ...(saveNext ? [saveNext] : []),
    ...(nextRow && (rows?.length ?? 0) > source.pageSize ? [{ label: t("Up next: {number}", { number: nextRow.number }), icon: <ArrowDownToLine />, run: goToNext }] : []),
  ];

  const bulk = ({ keys, clear }: Selection): RowAction[] => {
    const chapters = keys.map((k) => byKey.get(k)).filter((c): c is Chapter => !!c);
    const ids = chapters.map((c) => c.id);
    const jobs = chapters.filter((c) => c.job).map((c) => c.job!.id);
    const files = chapters.filter(deletableFile).map((c) => c.id);
    const here = chapters.filter((c) => saved[c.id]).map((c) => c.id);
    const jobNames: [QueueAction, string][] = [["top", t("Move to the top of the queue")], ["bottom", t("Move to the end of the queue")], ["pause", t("Pause")], ["resume", t("Resume")], ["retry", t("Retry")], ["remove", t("Remove from the queue")]];
    const save = () => {
      const added = queueSave(queued(chapters));
      if (added === 0) return toast.info(t("Already on this device"));
      toast.info(t("Saving {count} chapters on this device", { count: added }));
    };
    const more: RowAction[] = [
      { label: t("Mark unread"), icon: <EyeOff />, run: () => markMany(chapters, false) },
      ...(canSave && chapters.some(readable) ? [{ label: t("Save on this device"), icon: <Smartphone />, run: save }] : []),
      ...(here.length ? [{ label: t("Remove from this device"), icon: <Smartphone />, run: () => Promise.all(here.map(removeChapter)) }] : []),
      { label: t("Monitor"), icon: <Star />, run: () => monitor(ids, true) },
      { label: t("Process again"), icon: <RotateCcw />, run: () => process(ids) },
      ...(queues && jobs.length ? jobNames.map(([action, label]) => ({ label, danger: action === "remove", run: () => queueBulk(action, jobs) })) : []),
      ...(deletes && files.length ? [{ label: t("Delete files"), icon: <Trash2 />, danger: true, run: () => { afterDelete.current = clear; setDeleteIds(files); } }] : []),
    ];
    return [
      { label: t("Download"), icon: <Download />, run: () => search(ids) },
      { label: t("Mark read"), icon: <Eye />, run: () => markMany(chapters, true) },
      { label: t("Stop monitoring"), icon: <StarOff />, run: () => monitor(ids, false) },
      { label: t("More"), items: more.sort((a, b) => Number(!!a.danger) - Number(!!b.danger)) },
    ];
  };

  const removeFiles = useCallback(async () => {
    setDeleting(true);
    if (await deleteFiles(deleteIds)) {
      afterDelete.current?.();
      setDeleteIds([]);
    }
    setDeleting(false);
  }, [deleteIds, deleteFiles]);

  const files = (data ?? []).filter((c) => c.file);
  return (
    <section ref={top} aria-label={t("Chapters")} className="mb-6">
      <h2 className="mb-3 text-lg font-semibold">{t("Chapters ({count})", { count: data?.length ?? 0 })}</h2>
      {!reachable && anySaved && (
        <div role="status" className="mb-3 flex flex-col gap-2 rounded-lg border border-border bg-panel-2 px-3.5 py-3 text-sm">
          <span className="font-medium">{t("No connection to the server")}</span>
          <span className="text-muted">{offlineOnly ? t("Showing the chapters saved on this device. Everything else comes back when the server answers.") : t("Chapters not saved on this device can't be opened until the server answers.")}</span>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} />
            {t("Show all chapters anyway")}
          </label>
        </div>
      )}
      {borrow && data && <OtherLanguageChapters seriesId={seriesId} editions={editions} own={data} />}
      {error ? <ErrorBox error={error} /> : isLoading ? <Loading /> : (
        <DataList
          view={{ ...view, setPage: turnPage }}
          source={source}
          rowKey={keyOf}
          label={t("Chapters")}
          count={(n) => t("{count} chapters", { count: n.toLocaleString() })}
          filters={filters}
          common={4}
          fill={false}
          tint={(c) => c.id === nextChapterId}
          focus={focus}
          pageActions={pageActions}
          bulk={manage ? bulk : undefined}
          actions={(c) =>
            chapterActions(c, {
              manage,
              queues,
              canSave,
              next: c.id === nextChapterId,
              saved: !!saved[c.id] && !saving(saved[c.id]),
              versions: versions.get(c.id),
              save: (x) => saveOne(x.id),
              unsave: (x) => void removeChapter(x.id),
              mark: (x, read, scope) => void mark(x, read, scope),
              search: (id) => void search([id]),
              restore: (x) => void restore(x),
              monitor: (id, on) => void monitor([id], on),
              queue: (job, action) => void queueAction(job, action),
              explain: setExplain,
              details: setDetails,
              showVersions: setVersionsOf,
              remove: deletes ? (id) => { afterDelete.current = undefined; setDeleteIds([id]); } : undefined,
            })
          }
          empty={<p className="text-sm text-muted">{t("No chapters yet. Refresh the series to fetch the chapter list.")}</p>}
        />
      )}
      {manage && files.length > 0 && (
        <p className="mt-2 text-xs text-muted">{t("{count} chapters, {downloaded} downloaded, {size}", { count: data!.length, downloaded: files.length, size: bytes(files.reduce((n, c) => n + c.file!.size, 0)) })}</p>
      )}
      {details && <ChapterDetails chapter={byKey.get(keyOf(details)) ?? details} onClose={() => setDetails(null)} />}
      {explain && <DecisionModal seriesId={seriesId} chapter={explain} onClose={() => setExplain(null)} />}
      {versionsOf && (
        <VersionsModal
          chapterId={versionsOf.id}
          label={t("chapter {number}", { number: versionsOf.number })}
          onClose={() => setVersionsOf(null)}
          onCompare={(r) => (setVersionsOf(null), setCompare(r))}
        />
      )}
      {compare && <RecycledDrawer item={compare} onClose={() => setCompare(null)} onReprocess={(r) => (setCompare(null), setReprocessFrom(r))} />}
      {reprocessFrom && <ReprocessModal items={[reprocessFrom]} onClose={() => setReprocessFrom(null)} />}
      <Confirm
        open={deleteIds.length > 0}
        title={t("Delete chapter files")}
        message={t("Delete {count} chapter files? They will stay in the chapter list and will not download again until restored.", { count: deleteIds.length })}
        confirmLabel={t("Delete")}
        danger
        loading={deleting}
        onConfirm={removeFiles}
        onClose={() => setDeleteIds([])}
      />
    </section>
  );
}
