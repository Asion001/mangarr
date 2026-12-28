import { t } from "../../lib/i18n/core";
import { Fragment, useRef, useState } from "react";
import { Link } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, ArrowDownToLine, ArrowUpToLine, Ban, ListOrdered, Pause, Play, RotateCw, Trash2 } from "lucide-react";
import { api, ApiError, unwrap, type Job } from "../../api/client";
import { useQueue } from "../../api/queries";
import { Badge, Button, Confirm, EmptyState, ErrorBox, Loading, Menu, PageHeader, Progress, Switch, Table, Td, Th } from "../../components/ui";
import { chapterSpan, isPending, isRunning, queueGroups, queuePositions, selectionNeighbor } from "../../lib/queueOrder";
import { useListParam, useQueryParam } from "../../lib/urlState";
import { useToast } from "../../lib/toast";
import { useAccount } from "../../lib/account";
import { asked, Requester, requesterName } from "../../lib/requester";
import { describe, useLiveProgress } from "../../lib/liveProgress";
import { RequesterSelect, SearchBox, SourceSelect, useQueueFilters } from "./filters";

const tone = (s: string) => (s === "completed" ? "ok" : s === "failed" ? "err" : s === "paused" ? "warn" : s === "queued" ? "default" : "info");
// Finished chapters live in History, so the queue shows only what still
// needs something: waiting, running and failed jobs.
const statuses = ["downloading", "processing", "importing", "queued", "paused", "failed"] as const;
const statusLabel = (s: string) => ({ downloading: t("downloading"), processing: t("processing"), importing: t("importing"), queued: t("queued"), paused: t("paused"), failed: t("failed"), completed: t("completed") } as Record<string, string>)[s] ?? s;
type Action = "pause" | "resume" | "retry" | "remove" | "blocklist" | "top" | "bottom" | "before" | "after" | "sort";

const groupKey = "mangarr:queue-group";
const storedGroup = () => {
  try {
    return localStorage.getItem(groupKey) === "flat" ? "flat" : "series";
  } catch {
    return "series";
  }
};

/** How many failed entries show above the queue before "Show all". */
const failedShown = 5;

export function QueuePage({ mode }: { mode: "downloads" | "processing" }) {
  const qc = useQueryClient();
  const toast = useToast();
  // watching without library.manage: the queue as it is, nothing to change
  const manage = useAccount().can("queue.manage");
  const [status, setStatus] = useListParam("status");
  const [q, setQ] = useQueryParam("q");
  const [by, setBy] = useListParam("by");
  // one catalog's entries, also from a health warning or Sources → Reliability
  const [source, setSource] = useQueryParam("source");
  const [pageStr, setPage] = useListParam("page", "1");
  // grouped by series unless you switched it off (remembered per browser)
  const [groupParam, setGroupParam] = useListParam("group", storedGroup());
  const group = groupParam === "series";
  const setGroup = (on: boolean) => {
    const v = on ? "series" : "flat";
    try {
      localStorage.setItem(groupKey, v);
    } catch {
      /* private mode: the URL still carries it */
    }
    setGroupParam(v);
  };
  const page = Number(pageStr) || 1;
  const pageSize = 100;
  const kind = mode === "processing" ? "reprocess" as const : "download" as const;
  const wanted = status ? status.split(",") : [...statuses];
  // failed entries come first, in a list of their own, so they neither hide
  // behind a long queue nor push it off the page
  const apart = !status;
  const filter = { status: apart ? wanted.filter((s) => s !== "failed") : wanted, kind, q: q || undefined, source: source || undefined, requestedBy: by || undefined, includeDone: true };
  const { data, isLoading, isFetching, isPlaceholderData, error } = useQueue({ ...filter, page, pageSize });
  const { data: failed } = useQueue({ ...filter, status: ["failed"], page: 1, pageSize: failedShown }, apart && page === 1);
  const { data: filters } = useQueueFilters(kind);
  const allCount = statuses.reduce((sum, s) => sum + (data?.counts?.[s] ?? 0), 0);
  const liveMap = useLiveProgress();
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [allMatching, setAllMatching] = useState(false);
  const [lastClicked, setLastClicked] = useState<number | null>(null);
  const [confirm, setConfirm] = useState<{ action: Action; label: string } | null>(null);
  const [moving, setMoving] = useState(false);
  const moveLock = useRef(false);
  const [announcement, setAnnouncement] = useState("");
  // titles whose folded chapters are shown, as "section:series"
  const [opened, setOpened] = useState<Set<string>>(new Set());
  const failedItems = apart && page === 1 ? (failed?.items ?? []) : [];
  // while switching filters the old page can still hold failed entries
  const items = [...failedItems, ...(data?.items ?? []).filter((j) => !apart || j.status !== "failed")];
  const reorderDisabled = moving || isFetching || isPlaceholderData;
  const listed = data?.total ?? 0; // what the pages go through
  const total = listed + (apart ? data?.counts?.failed ?? 0 : 0);
  const state = data?.state;

  const refresh = () => Promise.all([
    qc.invalidateQueries({ queryKey: ["queue"] }),
    qc.invalidateQueries({ queryKey: ["series"] }),
  ]);
  const resetSelection = () => (setSelected(new Set()), setAllMatching(false), setLastClicked(null));
  const queueChanged = () => {
    const message = t("Queue changed. Refresh and try again.");
    setAnnouncement(message);
    toast.info(message);
  };
  const run = async (action: Action, ids?: number[], anchorId?: number) => {
    if (moveLock.current) return;
    moveLock.current = true;
    setMoving(true);
    try {
      const body = allMatching && !ids ? { action, filter: { statuses: wanted, kind, q: filter.q, source: filter.source, requestedBy: filter.requestedBy, includeDone: true } } : { action, ids: ids ?? [...selected], anchorId };
      const r = await unwrap(api.POST("/api/v1/queue/bulk", { body }));
      // failed entries whose chapter is already queued stay failed
      const skipped = r.skipped ? t("Skipped, chapter already in the queue: {count}", { count: r.skipped }) : "";
      const message = r.affected ? [t("{count} queue entries updated", { count: r.affected }), skipped].filter(Boolean).join(". ")
        : skipped || t("Queue changed. Refresh and try again.");
      toast.success(message);
      setAnnouncement(message);
      if (!ids) resetSelection();
    } catch (e) {
      toast.fromError(e);
      setAnnouncement(t("Could not reorder queue. Try again."));
    } finally {
      await refresh();
      moveLock.current = false;
      setMoving(false);
    }
  };
  // Moves the selected pending jobs one place past their pending neighbour,
  // keeping their order. At a page edge it looks at the neighbouring page.
  const moveSelected = async (direction: -1 | 1) => {
    if (reorderDisabled || moveLock.current) return;
    let anchor = selectionNeighbor(items, selected, direction);
    if (!anchor) {
      moveLock.current = true;
      setMoving(true);
      try {
        const adjacent = await unwrap(api.GET("/api/v1/queue", { params: { query: {
          ...filter, page: page + direction, pageSize, revision: data?.revision,
        } } }));
        anchor = adjacent.items.filter(isPending).at(direction === -1 ? -1 : 0);
        if (!anchor) queueChanged();
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) {
          queueChanged();
        } else toast.fromError(e);
      } finally {
        if (!anchor) await refresh();
        moveLock.current = false;
        setMoving(false);
      }
    }
    const ids = items.filter((job) => isPending(job) && selected.has(job.id)).map((job) => job.id);
    if (anchor && ids.length) await run(direction === -1 ? "before" : "after", ids, anchor.id);
  };
  const countStatuses = (values: string[]) => values.reduce((sum, value) =>
    sum + (!filter.status || filter.status.includes(value) ? data?.counts?.[value] ?? 0 : 0), 0);
  const runningCount = countStatuses(["importing", "processing", "downloading"]);
  const pendingEnd = runningCount + countStatuses(["queued", "paused"]);
  const selectedJobs = allMatching ? items : items.filter((job) => selected.has(job.id));
  const selectedPending = selectedJobs.filter(isPending);
  const canMove = (direction: -1 | 1) => !allMatching && selectedPending.length > 0 && (!!selectionNeighbor(items, selected, direction)
    || (direction === -1 ? (page - 1) * pageSize > runningCount : page * pageSize < pendingEnd));
  const positions = queuePositions(data?.items ?? [], (page - 1) * pageSize, runningCount);
  const pauseAll = async (minutes?: number) => {
    try {
      await unwrap(minutes === undefined ? api.POST("/api/v1/queue/resume") : api.POST("/api/v1/queue/pause", { body: { minutes } }));
      refresh();
    } catch (e) {
      toast.fromError(e);
    }
  };

  // click selects one row; shift+click selects the range from the last click
  const toggle = (idx: number, shift: boolean) => {
    setAllMatching(false);
    const id = items[idx].id;
    setSelected((cur) => {
      const next = new Set(cur);
      const lastIndex = items.findIndex((job) => job.id === lastClicked);
      if (shift && lastIndex >= 0) {
        const [a, b] = [Math.min(lastIndex, idx), Math.max(lastIndex, idx)];
        const on = !cur.has(id);
        for (let i = a; i <= b; i++) on ? next.add(items[i].id) : next.delete(items[i].id);
      } else if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    setLastClicked(id);
  };
  const pageAllSelected = items.length > 0 && items.every((j) => selected.has(j.id));
  const count = allMatching ? total : selected.size;
  const morePages = total > items.length;
  // everything matching the filter, across pages; a single page is just its rows
  const selectAll = () => {
    setSelected(new Set(items.map((j) => j.id)));
    setAllMatching(morePages);
  };
  const selectPage = () => (setAllMatching(false), setSelected(new Set(items.map((j) => j.id))));
  // a paused queue shows its waiting jobs as paused, not "queued"
  const shownStatus = (j: Job) => (j.status === "queued" && state?.paused ? "paused" : j.status);
  const sortDisabled = allMatching ? total < 2 : selectedPending.length < 2;
  const handPicked = allMatching ? t("Moving up or down works on a hand-picked selection") : undefined;

  const index = new Map(items.map((j, i) => [j.id, i]));
  const isSelected = (j: Job) => allMatching || selected.has(j.id);
  const liveOf = (j: Job) => (j.status === "completed" || j.status === "failed" ? undefined : liveMap.get(j.id) ?? j.live);
  const countIn = (list: readonly string[]) => list.reduce((sum, s) => sum + (wanted.includes(s) ? data?.counts?.[s] ?? 0 : 0), 0);
  const sections = [
    { key: "failed", title: t("Needs attention"), total: countIn(["failed"]), items: items.filter((j) => j.status === "failed") },
    { key: "now", title: t("Now"), total: countIn(["downloading", "processing", "importing"]), items: items.filter(isRunning) },
    { key: "next", title: t("Up next"), total: countIn(["queued", "paused"]), items: items.filter((j) => j.status !== "failed" && !isRunning(j)) },
  ].filter((s) => s.items.length > 0);
  const selectJobs = (jobs: Job[], on: boolean) => {
    setAllMatching(false);
    setSelected((cur) => {
      const next = new Set(cur);
      jobs.forEach((j) => (on ? next.add(j.id) : next.delete(j.id)));
      return next;
    });
  };
  const toggleOpen = (key: string) =>
    setOpened((cur) => {
      const next = new Set(cur);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  /** The section's rows: single chapters, and runs of one title's chapters folded into one. */
  const entries = (section: { key: string; items: Job[] }) =>
    (group ? queueGroups(section.items) : section.items.map((job) => ({ title: job.seriesTitle, seriesId: job.seriesId, jobs: [{ job, idx: 0 }] })))
      .map((g) => ({ key: `${section.key}:${g.seriesId}`, jobs: g.jobs.map(({ job }) => job) }));
  /** How many of a title's entries are on other pages, said on its row. */
  const chaptersText = (jobs: Job[]) => {
    const all = data?.seriesTotals?.[String(jobs[0].seriesId)] ?? 0;
    const here = (data?.items ?? []).filter((j) => j.seriesId === jobs[0].seriesId).length;
    const cut = jobs[0].status !== "failed" && all > here;
    return `${chapterSpan(jobs)}, ${cut ? t("{shown} of {total} chapters", { shown: jobs.length, total: all }) : t("{count} chapters", { count: jobs.length })}`;
  };
  const retry = (jobs: Job[]) => manage && jobs[0].status === "failed" && (
    <Button size="sm" icon={<RotateCw className="size-3.5" />} disabled={moving} onClick={() => run("retry", jobs.map((j) => j.id))}>{t("Retry")}</Button>
  );
  const showChapters = (key: string) => (
    <Button size="sm" aria-expanded={opened.has(key)} onClick={() => toggleOpen(key)}>{opened.has(key) ? t("Hide chapters") : t("Show chapters")}</Button>
  );
  const position = (j: Job) => (positions.has(j.id) ? positions.get(j.id) : "");

  const row = (j: Job, nested = false) => (
    <tr key={j.id} data-queue-job={j.id} className={isSelected(j) ? "bg-accent/5" : ""}>
      {manage && (
        <Td>
          <input type="checkbox" aria-label={t("Select")} checked={isSelected(j)} onChange={() => undefined} onClick={(e) => toggle(index.get(j.id) ?? 0, e.shiftKey)} />
        </Td>
      )}
      <Td className="tabular-nums">{position(j)}</Td>
      <Td className={nested ? "!pl-8" : ""}>
        {!nested && <Link to={`/series/${j.seriesId}`} className="font-medium hover:text-accent-2">{j.seriesTitle}</Link>}
        <div className="text-muted"><ChapterText job={j} /></div>
      </Td>
      <Td><JobStatus job={j} status={shownStatus(j)} live={liveOf(j)} /></Td>
      <Td>
        <Requester by={j.requestedBy} />
        <div className="text-xs text-muted">{asked(j.requestedBy, j.createdAt)}</div>
      </Td>
      <Td className="break-words text-muted">{sourceText(j)}</Td>
      <Td className="text-right">{retry([j])}</Td>
    </tr>
  );
  const groupRow = (key: string, jobs: Job[]) => {
    const all = jobs.every(isSelected);
    const first = jobs[0];
    return (
      <tr key={`group-${first.id}`} className={all ? "bg-accent/5" : ""}>
        {manage && (
          <Td>
            <input type="checkbox" aria-label={t("Select {name}", { name: first.seriesTitle })} checked={all} onChange={(e) => selectJobs(jobs, e.target.checked)} />
          </Td>
        )}
        <Td className="tabular-nums">{position(first)}</Td>
        <Td>
          <Link to={`/series/${first.seriesId}`} className="font-medium hover:text-accent-2">{first.seriesTitle}</Link>
          <div className="text-muted">{chaptersText(jobs)}</div>
        </Td>
        <Td><GroupStatus jobs={jobs} status={shownStatus} /></Td>
        <Td>
          <GroupRequester jobs={jobs} />
          <div className="text-xs text-muted">{asked(sameRequester(jobs) ? first.requestedBy : undefined, first.createdAt)}</div>
        </Td>
        <Td className="break-words text-muted">{groupSource(jobs)}</Td>
        <Td><div className="flex flex-wrap justify-end gap-1">{retry(jobs)}{showChapters(key)}</div></Td>
      </tr>
    );
  };

  const card = (j: Job, nested = false) => (
    <li key={j.id} className={`flex gap-3 rounded-lg border p-3 ${nested ? "ml-4" : ""} ${isSelected(j) ? "border-accent/50 bg-accent/5" : "border-border bg-panel"}`}>
      {manage && <input type="checkbox" className="mt-1" aria-label={t("Select")} checked={isSelected(j)} onChange={() => undefined} onClick={(e) => toggle(index.get(j.id) ?? 0, e.shiftKey)} />}
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            {!nested && <Link to={`/series/${j.seriesId}`} className="block truncate font-medium hover:text-accent-2">{j.seriesTitle}</Link>}
            <div className="text-sm text-muted"><ChapterText job={j} />{j.sourceName && ` · ${j.sourceName}`}</div>
          </div>
          {retry([j]) || <span className="text-sm tabular-nums text-muted">{position(j)}</span>}
        </div>
        <div className="mt-2"><JobStatus job={j} status={shownStatus(j)} live={liveOf(j)} /></div>
        <div className="mt-2 text-xs text-muted"><Requester by={j.requestedBy} />{" · " + asked(j.requestedBy, j.createdAt)}</div>
      </div>
    </li>
  );
  const groupCard = (key: string, jobs: Job[]) => {
    const all = jobs.every(isSelected);
    const first = jobs[0];
    return (
      <li key={`group-${first.id}`} className={`flex gap-3 rounded-lg border p-3 ${all ? "border-accent/50 bg-accent/5" : "border-border bg-panel"}`}>
        {manage && <input type="checkbox" className="mt-1" aria-label={t("Select {name}", { name: first.seriesTitle })} checked={all} onChange={(e) => selectJobs(jobs, e.target.checked)} />}
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <Link to={`/series/${first.seriesId}`} className="block truncate font-medium hover:text-accent-2">{first.seriesTitle}</Link>
              <div className="text-sm text-muted">{chaptersText(jobs)}</div>
            </div>
            <span className="text-sm tabular-nums text-muted">{position(first)}</span>
          </div>
          <div className="mt-2"><GroupStatus jobs={jobs} status={shownStatus} /></div>
          <div className="mt-2 text-xs text-muted"><GroupRequester jobs={jobs} />{" · " + asked(sameRequester(jobs) ? first.requestedBy : undefined, first.createdAt)}</div>
          <div className="mt-2 flex flex-wrap gap-1">{showChapters(key)}{retry(jobs)}</div>
        </div>
      </li>
    );
  };
  const clearFilters = () => (setStatus(""), setQ(""), setBy(""), setSource(""), setPage("1"), resetSelection());
  const refilter = (set: (v: string) => void) => (v: string) => (set(v), setPage("1"), resetSelection());

  return (
    <>
      <PageHeader
        title={mode === "processing" ? t("Processing queue") : t("Download queue")}
        docTitle={`${mode === "processing" ? t("Processing queue") : t("Download queue")}${total > 0 ? ` (${total})` : ""}`}
        subtitle={mode === "processing" ? t("Every chapter waiting to be upscaled or encoded, in processing order") : t("Chapters waiting to be downloaded and imported, in download order")}
        actions={
          <>
            {manage && !state?.paused && (
              <Menu label={t("Pause")} icon={<Pause className="size-4" />} align="right" items={[
                { label: t("for 1 hour"), onSelect: () => void pauseAll(60) },
                { label: t("for 6 hours"), onSelect: () => void pauseAll(360) },
                { label: t("for 24 hours"), onSelect: () => void pauseAll(1440) },
                { label: t("until resumed"), onSelect: () => void pauseAll(0) },
              ]} />
            )}
          </>
        }
      />
      {state?.paused && (
        <div role="status" className="mb-3 flex flex-wrap items-center gap-3 rounded-lg border border-warn/40 bg-warn/10 px-4 py-3 text-sm">
          <Pause className="size-4 shrink-0 text-warn" />
          <span className="flex-1">
            <span className="font-medium">{t("Queue paused")}</span>
            <span className="text-muted">
              {" · "}
              {state.pausedUntil ? t("until {time}", { time: new Date(state.pausedUntil).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) }) : t("until you resume")}
              {" · "}
              {t("{count} waiting", { count: data?.counts?.queued ?? 0 })}
            </span>
          </span>
          {manage && <Button size="sm" variant="primary" icon={<Play className="size-3.5" />} onClick={() => pauseAll()}>{t("Resume queue")}</Button>}
        </div>
      )}
      {mode === "processing" && state?.processingWait === "worker" && (
        <p className="mb-3 text-sm text-warn">{t("Waiting for a worker: processing runs on workers and none with the encode role is online")}</p>
      )}
      {state?.quiet?.windows?.length ? (
        <p className="mb-3 text-sm text-warn">{t("Quiet hours (")}{state.quiet.windows.join(", ")}):{" "}
          {[state.quiet.pauseDownloads && "downloads paused", state.quiet.pauseProcessing && "processing paused", state.quiet.throttle && `${state.quiet.throttle} throttling`]
            .filter(Boolean)
            .join(", ")}
        </p>
      ) : null}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <SearchBox value={q} onChange={refilter(setQ)} />
        <RequesterSelect options={filters?.requesters} value={by} onChange={refilter(setBy)} />
        <SourceSelect options={filters?.sources} value={source} onChange={refilter(setSource)} />
        <span className="hidden sm:flex sm:items-center"><Switch checked={group} onChange={setGroup} label={t("Group by title")} /></span>
      </div>
      <div className={`mb-4 flex-wrap items-center gap-2 ${status ? "flex" : "hidden sm:flex"}`}>
        {/* nothing to filter in an empty queue */}
        {(allCount > 0 || status) && <button
          onClick={() => (setStatus(""), setPage("1"), resetSelection())}
          className={`rounded-full border px-3 py-1 text-xs ${!status ? "border-accent bg-accent/15 text-fg" : "border-border text-muted hover:text-fg"}`}
          title={t("Show every status")}
        >{t("all") + " "}{allCount}
        </button>}
        {statuses.map((s) => {
          const n = data?.counts?.[s] ?? 0;
          const on = status.split(",").includes(s);
          if (!n && !on) return null;
          return (
            <button
              key={s}
              onClick={() => (setStatus(on ? status.split(",").filter((x) => x !== s && x).join(",") : [...status.split(",").filter(Boolean), s].join(",")), setPage("1"), resetSelection())}
              className={`rounded-full border px-3 py-1 text-xs ${on ? "border-accent bg-accent/15 text-fg" : "border-border text-muted hover:text-fg"}`}
            >
              {statusLabel(s)} {n}
            </button>
          );
        })}
      </div>

      <p role="status" aria-live="polite" className="sr-only">{announcement}</p>
      {manage && count > 0 && (
        <div className="sticky top-0 z-10 mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-accent/40 bg-panel p-2 text-sm shadow">
          <span className="font-medium">{t("{count} selected", { count })}</span>
          {!allMatching && !(pageAllSelected && !morePages) && (
            <Button size="sm" variant="ghost" onClick={selectAll}>{morePages ? t("Select all {count}", { count: total }) : t("Select all")}</Button>
          )}
          {morePages && !pageAllSelected && (
            <Button size="sm" variant="ghost" onClick={selectPage}>{t("Select page")}</Button>
          )}
          <Button size="sm" variant="ghost" onClick={resetSelection}>{t("Clear")}</Button>
          <div className="ml-auto flex flex-wrap gap-1">
              <span className="md:hidden">
                <Menu label={t("Move")} icon={<ListOrdered className="size-3.5" />} items={[
                  { label: t("Up"), onSelect: () => void moveSelected(-1), hidden: reorderDisabled || !canMove(-1) },
                  { label: t("Down"), onSelect: () => void moveSelected(1), hidden: reorderDisabled || !canMove(1) },
                  { label: t("Top"), onSelect: () => void run("top"), hidden: reorderDisabled || !selectedPending.length },
                  { label: t("Bottom"), onSelect: () => void run("bottom"), hidden: reorderDisabled || !selectedPending.length },
                  { label: t("Sort by chapter"), onSelect: () => void run("sort"), hidden: reorderDisabled || sortDisabled },
                ]} />
              </span>
            <span className="hidden flex-wrap gap-1 md:flex">
              <Button size="sm" disabled={reorderDisabled || !canMove(-1)} title={handPicked} icon={<ArrowUp className="size-3.5" />} onClick={() => void moveSelected(-1)}>{t("Up")}</Button>
              <Button size="sm" disabled={reorderDisabled || !canMove(1)} title={handPicked} icon={<ArrowDown className="size-3.5" />} onClick={() => void moveSelected(1)}>{t("Down")}</Button>
              <Button size="sm" disabled={reorderDisabled || !selectedPending.length} icon={<ArrowUpToLine className="size-3.5" />} onClick={() => run("top")}>{t("Top")}</Button>
              <Button size="sm" disabled={reorderDisabled || !selectedPending.length} icon={<ArrowDownToLine className="size-3.5" />} onClick={() => run("bottom")}>{t("Bottom")}</Button>
              <Button size="sm" disabled={reorderDisabled || sortDisabled} title={t("Put the selected chapters in chapter order, in the places they already hold")} icon={<ListOrdered className="size-3.5" />} onClick={() => run("sort")}>{t("Sort by chapter")}</Button>
            </span>
            <span className="mx-1 hidden w-px self-stretch bg-border md:block" />
            <Button size="sm" disabled={!selectedJobs.some((job) => job.status === "queued" || isRunning(job))} icon={<Pause className="size-3.5" />} onClick={() => run("pause")}>{t("Pause")}</Button>
            <Button size="sm" disabled={!selectedJobs.some((job) => job.status === "paused")} icon={<Play className="size-3.5" />} onClick={() => run("resume")}>{t("Resume")}</Button>
            <Button size="sm" disabled={!selectedJobs.some((job) => job.status === "failed")} icon={<RotateCw className="size-3.5" />} onClick={() => run("retry")}>{t("Retry")}</Button>
            <Button size="sm" icon={<Ban className="size-3.5" />} onClick={() => setConfirm({ action: "blocklist", label: t("Remove and blocklist") })}>{t("Blocklist")}</Button>
            <Button size="sm" variant="danger" icon={<Trash2 className="size-3.5" />} onClick={() => setConfirm({ action: "remove", label: t("Remove") })}>{t("Remove")}</Button>
          </div>
        </div>
      )}
      {isLoading && <Loading />}
      {error && <ErrorBox error={error} />}
      {data && total === 0 && (q || by || source || status ? (
        <EmptyState title={t("Nothing matches these filters")}><Button size="sm" onClick={clearFilters}>{t("Clear filters")}</Button></EmptyState>
      ) : (
        <EmptyState title={t("Queue is empty")}>{t("New chapters are queued automatically when a monitored series gets an update.")}</EmptyState>
      ))}
      {sections.map((section) => {
        const all = section.items.every(isSelected);
        return (
          <section key={section.key} aria-labelledby={`queue-${section.key}`} className="mb-5">
            <div className="mb-2 flex items-center gap-2 text-sm">
              <h2 id={`queue-${section.key}`} className="font-semibold">{section.title}</h2>
              <span className="text-muted">{section.total}</span>
              {section.key === "failed" && apart && section.total > section.items.length && (
                <Button size="sm" variant="ghost" onClick={() => refilter(setStatus)("failed")}>{t("Show all {count}", { count: section.total })}</Button>
              )}
            </div>
            <ul className="flex flex-col gap-2 md:hidden">
              {entries(section).map(({ key, jobs }) => (jobs.length === 1 ? card(jobs[0]) : (
                <Fragment key={jobs[0].id}>{groupCard(key, jobs)}{opened.has(key) && jobs.map((j) => card(j, true))}</Fragment>
              )))}
            </ul>
            <div className="hidden md:block">
              <Table className="[&>table]:min-w-[54rem] [&>table]:table-fixed">
                <thead>
                  <tr>
                    {manage && (
                      <Th className="w-10">
                        <input type="checkbox" aria-label={t("Select {name}", { name: section.title })} checked={all} onChange={(e) => selectJobs(section.items, e.target.checked)} />
                      </Th>
                    )}
                    <Th className="w-14">#</Th>
                    <Th>{t("Title")}</Th>
                    <Th className="w-[24%]">{t("Status")}</Th>
                    <Th className="w-[18%]">{t("Requested by")}</Th>
                    <Th className="w-[13%]">{t("Source")}</Th>
                    <Th className="w-36"><span className="sr-only">{t("Actions")}</span></Th>
                  </tr>
                </thead>
                <tbody>
                  {entries(section).map(({ key, jobs }) => (jobs.length === 1 ? row(jobs[0]) : (
                    <Fragment key={jobs[0].id}>{groupRow(key, jobs)}{opened.has(key) && jobs.map((j) => row(j, true))}</Fragment>
                  )))}
                </tbody>
              </Table>
            </div>
          </section>
        );
      })}
      {listed > pageSize && (
        <div className="mt-4 flex items-center justify-center gap-3 text-sm">
          <Button size="sm" disabled={page <= 1} onClick={() => setPage(String(page - 1))}>{t("Previous")}</Button>
          <span className="text-muted">{t("Page") + " "}{page}{" " + t("of") + " "}{Math.ceil(listed / pageSize)}
          </span>
          <Button size="sm" disabled={page * pageSize >= listed} onClick={() => setPage(String(page + 1))}>{t("Next")}</Button>
        </div>
      )}
      <Confirm
        open={!!confirm}
        title={confirm?.label ?? ""}
        danger
        confirmLabel={confirm?.label}
        message={
          confirm?.action === "blocklist"
            ? t("Remove {count} entries and blocklist their releases? Other sources may be tried.", { count })
            : count === 1 ? t("Remove this entry from the queue?") : t("Remove {count} entries from the queue?", { count })
        }
        onConfirm={async () => {
          if (confirm) await run(confirm.action);
          setConfirm(null);
        }}
        onClose={() => setConfirm(null)}
      />
    </>
  );
}

const sourceText = (j: Job) => [j.sourceName, j.scanlator].filter(Boolean).join(" · ");
const groupSource = (jobs: Job[]) => (new Set(jobs.map((j) => j.sourceName)).size === 1 ? jobs[0].sourceName : t("Several sources"));
const sameRequester = (jobs: Job[]) => new Set(jobs.map((j) => `${j.requestedBy?.kind}:${j.requestedBy?.name}:${j.requestedBy?.via}`)).size === 1;

/** Who asked for a run of chapters: one person, or everyone who did. */
function GroupRequester({ jobs }: { jobs: Job[] }) {
  if (sameRequester(jobs)) return <Requester by={jobs[0].requestedBy} />;
  return <span>{[...new Set(jobs.map((j) => requesterName(j.requestedBy)))].join(", ")}</span>;
}

function ChapterText({ job }: { job: Job }) {
  return (
    <>
      {t("Chapter {n}", { n: job.chapter })}
      {job.isUpgrade && <span className="ml-1.5"><Badge tone="info">{t("upgrade")}</Badge></span>}
    </>
  );
}

function JobStatus({ job, status, live }: { job: Job; status: string; live?: Job["live"] }) {
  const attempt = job.attempt > 0 && job.status !== "completed" && <span className="ml-1 text-xs text-muted">{t("try") + " "}{job.attempt + 1}</span>;
  const worker = job.worker && <span className="ml-1"><Badge tone="info" title={t("Being done on this worker")}>{job.worker}</Badge></span>;
  return (
    <>
      {isRunning(job) ? (
        <>
          <Progress value={live ? (live.total > 0 ? (live.done / live.total) * 100 : 0) : job.progress} tone="accent" />
          <div className="mt-1 text-xs text-muted">
            {statusLabel(status)}{", "}{live ? describe(live) : `${job.pagesDone}/${job.pagesTotal} ${t("pages")}`}{attempt}{worker}
          </div>
        </>
      ) : (
        <><Badge tone={tone(status)}>{statusLabel(status)}</Badge>{attempt}{worker}</>
      )}
      {job.error && (
        <div className={`mt-1 line-clamp-2 break-words text-xs ${job.status === "failed" ? "text-err" : "text-warn"}`} title={job.error}>{job.error}</div>
      )}
    </>
  );
}

function GroupStatus({ jobs, status }: { jobs: Job[]; status: (j: Job) => string }) {
  const error = jobs.find((j) => j.error);
  return (
    <>
      <span className="inline-flex flex-wrap gap-1">
        {[...new Set(jobs.map(status))].map((s) => <Badge key={s} tone={tone(s)}>{statusLabel(s)}</Badge>)}
      </span>
      {error && <div className={`mt-1 line-clamp-2 break-words text-xs ${error.status === "failed" ? "text-err" : "text-warn"}`} title={error.error}>{error.error}</div>}
    </>
  );
}
