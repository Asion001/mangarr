import { useEffect, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowDownToLine, ArrowUp, ArrowUpToLine, Ban, BookOpen, ChevronsDown, ChevronsUp, Columns2, ListOrdered, Pause, Play, RotateCw, Trash2 } from "lucide-react";
import { api, unwrap, type Job, type S } from "../../api/client";
import type { RowAction } from "../../components/list/actions";
import { DataList, type TitleItem } from "../../components/list/DataList";
import { Badge, Button, Confirm, EmptyState, Progress } from "../../components/ui";
import { useAccount } from "../../lib/account";
import { useDocumentTitle } from "../../lib/documentTitle";
import { dateTime, relative } from "../../lib/format";
import { t } from "../../lib/i18n/core";
import type { FilterField } from "../../lib/listQuery";
import { useListView, type Column, type Grouping } from "../../lib/listView";
import { describe, eta, useLiveProgress, type LiveProgress } from "../../lib/liveProgress";
import { throughput } from "../../lib/processingMetrics";
import { isPending, isRunning, section, sections } from "../../lib/queueOrder";
import { asked, Requester, requesterName } from "../../lib/requester";
import { useToast } from "../../lib/toast";
import { useQueryParam } from "../../lib/urlState";
import { useOldFilters } from "../../lib/useOldFilters";
import { useCurrentTitle, useServerList, useServerText } from "../../lib/useServerList";

/** useQueueFilters: the people and catalogs the queue can be filtered by. */
const useQueueFilters = (kind: "download" | "reprocess") =>
  useQuery({ queryKey: ["queue", "filters", kind], queryFn: () => unwrap(api.GET("/api/v1/queue/filters", { params: { query: { kind } } })), placeholderData: (prev) => prev });

// Finished chapters live in History, so the queue shows only what still
// needs something: waiting, running and failed jobs.
const statuses = ["failed", "downloading", "processing", "importing", "queued", "paused"];
const statusLabel = (s: string) => ({ downloading: t("Downloading"), processing: t("Processing"), importing: t("Importing"), queued: t("Queued"), paused: t("Paused"), failed: t("Failed"), completed: t("Completed") } as Record<string, string>)[s] ?? s;
const statusTone = (s: string) => (s === "failed" ? "err" : s === "paused" ? "warn" : s === "queued" ? "default" : "info");
type Action = S["QueueBulkInput"]["action"];
const isComparison = (j: Job) => j.kind === "compare";
/** priorityText names why an entry goes before the others, if it does. */
const priorityText = (j: Job) => (j.reading ? t("Being read") : j.highPriority ? t("High priority") : "");
type Title = S["QueueTitle"];

/** nowText says what is happening to a title: "1 failed, next is #1". */
function nowText(x: Title) {
  const [now] = x.now ?? [];
  return [
    x.failed > 0 && t("{count} failed", { count: x.failed }),
    now && (now.status === "downloading" ? t("downloading chapter {n}", { n: now.chapter }) : now.status === "importing" ? t("importing chapter {n}", { n: now.chapter }) : t("processing chapter {n}", { n: now.chapter })),
    x.place > 0 && !now && t("next is #{n}", { n: x.place }),
  ].filter(Boolean).join(", ");
}
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function QueuePage({ mode }: { mode: "downloads" | "processing" }) {
  const qc = useQueryClient();
  const toast = useToast();
  // watching without queue.manage: the queue as it is, nothing to change
  const manage = useAccount().can("queue.manage");
  useOldFilters(["status", "source", "by"]);
  const kind = mode === "processing" ? "reprocess" as const : "download" as const;
  const name = mode === "processing" ? t("Processing queue") : t("Download queue");
  const live = useLiveProgress();
  const liveOf = (j: Job) => (isRunning(j) ? live.get(j.id) ?? j.live : undefined);
  const [paused, setPausedShown] = useState(false);
  // a paused queue shows its waiting jobs as paused, not "queued"
  const statusOf = (j: Job) => (j.status === "queued" && paused ? "paused" : j.status);
  const { data: known } = useQueueFilters(kind);
  const people = (known?.requesters ?? []).map((o) => ({ value: requesterName(o.by), label: requesterName(o.by), send: o.value }));
  const sources = (known?.sources ?? []).map((o) => ({ value: o.name || o.value, label: o.name || o.value, send: o.value }));

  const columns: Column<Job>[] = [
    { id: "chapter", label: t("Chapter"), text: (j) => t("Chapter {n}", { n: j.chapter }), sort: "server" },
    { id: "place", label: t("Place"), text: (j) => (j.place ? `#${j.place}` : ""), sort: "server", className: "tabular-nums" },
    { id: "status", label: t("Status"), text: (j) => statusLabel(statusOf(j)), cell: (j) => <JobStatus job={j} status={statusOf(j)} live={liveOf(j)} short={view.phone} />, sort: "server", badge: true, className: "min-w-44" },
    { id: "by", label: t("Requested by"), text: (j) => requesterName(j.requestedBy), cell: (j) => <Two top={<Requester by={j.requestedBy} />} under={asked(j.requestedBy, j.createdAt)} />, sort: "server", className: "whitespace-nowrap" },
    { id: "source", label: t("Source"), text: (j) => j.sourceName, cell: (j) => j.sourceName ? <Two top={j.sourceName} under={j.scanlator} /> : null, sort: "server", className: "whitespace-nowrap" },
    { id: "added", label: t("Added"), text: (j) => relative(j.createdAt), cell: (j) => <span title={dateTime(j.createdAt)}>{relative(j.createdAt)}</span>, sort: "server", desc: true, className: "whitespace-nowrap" },
    { id: "scanlator", label: t("Scanlator"), text: (j) => j.scanlator, sort: "server" },
    { id: "kind", label: t("Kind"), text: (j) => (isComparison(j) ? t("Model comparison") : j.isUpgrade ? t("Upgrade") : t("New chapter")), sort: "server" },
    { id: "priority", label: t("Priority"), text: (j) => priorityText(j) || t("Normal"), sort: "server" },
    { id: "profile", label: t("Profile"), text: (j) => j.profile ?? "", sort: "server" },
    { id: "worker", label: t("Worker"), text: (j) => j.worker ?? "" },
    { id: "pages", label: t("Pages"), text: (j) => (j.pagesTotal ? String(j.pagesTotal) : ""), sort: "server", desc: true, right: true },
    { id: "speed", label: t("Speed"), text: (j) => { const p = liveOf(j); return p?.rate ? throughput(p.rate, 1) : ""; }, right: true },
    { id: "left", label: t("Time left"), text: (j) => { const p = liveOf(j); return p?.eta ? eta(p.eta) : ""; }, right: true },
    { id: "tries", label: t("Tries"), text: (j) => String(j.attempt + (isPending(j) ? 0 : 1)), sort: "server", desc: true, right: true },
    { id: "next", label: t("Next try"), text: (j) => (j.status === "queued" && j.attempt > 0 ? relative(j.notBefore) : ""), sort: "server" },
    { id: "started", label: t("Started"), text: (j) => (j.startedAt ? relative(j.startedAt) : ""), sort: "server", desc: true, className: "whitespace-nowrap" },
    { id: "changed", label: t("Last change"), text: (j) => relative(j.updatedAt), sort: "server", desc: true, className: "whitespace-nowrap" },
    { id: "error", label: t("Error"), text: (j) => j.error, sort: "server", className: "max-w-md text-xs text-err", tone: () => "text-err" },
  ];
  const groupings: Grouping<Job>[] = [
    { id: "title", label: t("Title"), key: (j) => String(j.seriesId), head: (j) => j.seriesTitle, coverOf: (j) => j.seriesId },
    { id: "status", label: t("Status"), key: (j) => String(section(j)), head: (j) => sections()[section(j)] },
    { id: "source", label: t("Source"), key: (j) => j.sourceName, head: (j) => j.sourceName || t("No source") },
    { id: "by", label: t("Requested by"), key: (j) => requesterName(j.requestedBy), head: (j) => requesterName(j.requestedBy) },
    { id: "kind", label: t("Kind"), key: (j) => (isComparison(j) ? "compare" : String(j.isUpgrade)), head: (j) => (isComparison(j) ? t("Model comparisons") : j.isUpgrade ? t("Upgrades") : t("New chapters")) },
  ];
  const filters: FilterField<Job>[] = [
    { key: "status", label: t("Status"), kind: "choice", options: statuses.filter((s) => kind === "download" || s !== "downloading").map((s) => ({ value: s, label: statusLabel(s) })) },
    { key: "by", label: t("Requested by"), kind: "choice", options: people },
    { key: "source", label: t("Source"), kind: "choice", options: sources },
    { key: "title", label: t("Title"), kind: "text" },
    { key: "chapter", label: t("Chapter"), kind: "number", hint: ">24 <35" },
    { key: "scanlator", label: t("Scanlator"), kind: "text" },
    { key: "kind", label: t("New chapter or upgrade"), kind: "choice", options: [{ value: "new", label: t("New chapter") }, { value: "upgrade", label: t("Upgrade") }, ...(kind === "reprocess" ? [{ value: "compare", label: t("Model comparison") }] : [])] },
    { key: "priority", label: t("Priority"), kind: "choice", options: [{ value: "high", label: t("High priority") }, { value: "normal", label: t("Normal") }] },
    { key: "profile", label: t("Profile"), kind: "text" },
    { key: "added", label: t("Added, days ago"), kind: "days", hint: "<7" },
    { key: "tries", label: t("Tries"), kind: "number", hint: ">1" },
    { key: "place", label: t("Place"), kind: "number", hint: "<10" },
    { key: "error", label: t("Error"), kind: "text" },
  ];
  const view = useListView({ id: mode === "processing" ? "processing" : "queue", columns, shown: ["place", "status", "by", "source"], phoneShown: ["status", "by", "source", "error"], groupings, group: ["title"], titles: true });

  const [order, setOrder] = useQueryParam("order");
  const listOf = (q?: string, seriesId?: string) => ({ status: statuses, kind, q, seriesId: seriesId ? Number(seriesId) : undefined });
  const find = listOf(useServerText(view.text, filters) || undefined);
  const titlesOf = useQuery({
    queryKey: ["queue", "titles", find],
    queryFn: async () => (await unwrap(api.GET("/api/v1/queue/titles", { params: { query: find } }))) ?? [],
    placeholderData: (prev) => prev,
    enabled: view.titlesLeft || view.groups[0]?.id === "title",
  });
  const orders: { id: string; label: string; by?: (a: Title, b: Title) => number }[] = [
    { id: "", label: t("queue order") },
    { id: "title", label: t("title"), by: (a, b) => a.title.localeCompare(b.title) },
    { id: "count", label: t("most chapters"), by: (a, b) => b.count - a.count },
  ];
  const chosen = orders.find((o) => o.id === order) ?? orders[0];
  const ordered = chosen.by ? [...(titlesOf.data ?? [])].sort(chosen.by) : titlesOf.data ?? [];
  const byId = new Map(ordered.map((x) => [String(x.seriesId), x]));
  const [current, choose] = useCurrentTitle(view, titlesOf.data && ordered.map((x) => String(x.seriesId)));
  const one = view.titlesLeft && byId.has(current) ? current : "";
  const loadKeys = async (q?: string, seriesId?: string) =>
    (await unwrap(api.GET("/api/v1/queue/keys", { params: { query: listOf(q, seriesId) } })) ?? []).map((k) => ({ key: String(k.id), of: String(k.seriesId) }));
  const source = useServerList<Job, S["QueueResponse"]>(view, {
    queryKey: ["queue", kind, one],
    load: (s) => unwrap(api.GET("/api/v1/queue", { params: { query: { ...s, ...listOf(s.q, one), sort: s.sort } } })),
    keys: (s) => loadKeys(s.q),
    filters,
    found: view.titlesLeft && titlesOf.data ? titlesOf.data.reduce((n, x) => n + x.count, 0) : undefined,
    enabled: !view.titlesLeft || !!titlesOf.data || !!titlesOf.error,
  });
  const state = source.first?.state;
  const counts = source.first?.counts;
  useEffect(() => setPausedShown(!!state?.paused), [state?.paused]);
  useDocumentTitle(source.total > 0 ? `${name} (${source.total})` : name);

  const [confirm, setConfirm] = useState<{ action: Action; ids: number[]; done?: () => void } | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (action: Action, ids: number[], done?: () => void) => {
    if (busy || !ids.length) return;
    setBusy(true);
    try {
      const r = await unwrap(api.POST("/api/v1/queue/bulk", { body: { action, ids } }));
      // failed entries whose chapter is already queued stay failed
      const skipped = r.skipped ? t("Skipped, chapter already in the queue: {count}", { count: r.skipped }) : "";
      if (r.affected) toast.success([t("{count} queue entries updated", { count: r.affected }), skipped].filter(Boolean).join(". "));
      else toast.info(skipped || (action === "up" || action === "down" ? t("Nothing to move past in the queue") : t("There was nothing to change")));
      done?.();
    } catch (e) {
      toast.fromError(e);
    } finally {
      await Promise.all([qc.invalidateQueries({ queryKey: ["queue"] }), qc.invalidateQueries({ queryKey: ["series"] })]);
      setBusy(false);
    }
  };
  const ofTitle = (id: string, action: Action) => async () => {
    try {
      const ids = (await loadKeys(source.search.q, id)).map((k) => Number(k.key));
      if (action === "remove" || action === "blocklist") setConfirm({ action, ids });
      else await run(action, ids);
    } catch (e) {
      toast.fromError(e);
    }
  };
  const pauseAll = async (minutes?: number) => {
    try {
      await unwrap(minutes === undefined ? api.POST("/api/v1/queue/resume") : api.POST("/api/v1/queue/pause", { body: { minutes } }));
      await qc.invalidateQueries({ queryKey: ["queue"] });
    } catch (e) {
      toast.fromError(e);
    }
  };
  /** moves are the ways to change something's place in the queue. */
  const moves = (go: (a: Action) => () => unknown): RowAction[] => [
    { label: t("Move up"), icon: <ArrowUp />, run: go("up"), disabled: busy },
    { label: t("Move down"), icon: <ArrowDown />, run: go("down"), disabled: busy },
    { label: t("To the top"), icon: <ArrowUpToLine />, run: go("top"), disabled: busy },
    { label: t("To the bottom"), icon: <ArrowDownToLine />, run: go("bottom"), disabled: busy },
  ];
  /** priorities give entries high priority, for which the rest pauses, or take it. */
  const priorities = (go: (a: Action) => () => unknown, give: boolean, take: boolean): RowAction[] => [
    ...(give ? [{ label: t("High priority"), icon: <ChevronsUp />, run: go("high"), disabled: busy }] : []),
    ...(take ? [{ label: t("Normal priority"), icon: <ChevronsDown />, run: go("normal"), disabled: busy }] : []),
  ];
  const openComparison = (j: Job): RowAction[] => (isComparison(j) ? [{ label: t("Open comparison"), icon: <Columns2 />, to: `/system/compare-models?run=${j.comparisonId}`, tap: true }] : []);
  const openTitle = (id: number): RowAction => ({ label: t("Open title"), icon: <BookOpen />, to: `/series/${id}`, tap: true });
  const rowActions = (j: Job): RowAction[] => {
    const open = [...openComparison(j), { ...openTitle(j.seriesId), tap: !isComparison(j) }];
    if (!manage) return open;
    const go = (a: Action) => () => run(a, [j.id]);
    return [
      ...(j.status === "failed" ? [{ label: t("Retry"), icon: <RotateCw />, run: go("retry"), main: true, disabled: busy }] : []),
      ...priorities(go, !j.highPriority, j.highPriority),
      ...(isPending(j) ? moves(go) : []),
      ...(j.status === "paused" ? [{ label: t("Resume"), icon: <Play />, run: go("resume") }] : j.status === "failed" ? [] : [{ label: t("Pause"), icon: <Pause />, run: go("pause") }]),
      ...open,
      ...(j.releaseId ? [{ label: t("Blocklist this release"), icon: <Ban />, run: () => setConfirm({ action: "blocklist", ids: [j.id] }) }] : []),
      { label: t("Remove from the queue"), icon: <Trash2 />, danger: true, run: () => setConfirm({ action: "remove", ids: [j.id] }) },
    ];
  };
  const titleActions = (item: TitleItem): RowAction[] => {
    const x = byId.get(item.id);
    if (!manage || !x) return [openTitle(Number(item.id))];
    const go = (a: Action) => ofTitle(item.id, a);
    return [
      ...(x.waiting ? [{ label: t("Move to top"), icon: <ArrowUpToLine />, main: true, run: go("top"), disabled: busy }] : []),
      ...(x.failed ? [{ label: t("Retry failed"), icon: <RotateCw />, main: !x.waiting, run: go("retry"), disabled: busy }] : []),
      ...(x.waiting ? [{ label: t("Move to bottom"), icon: <ArrowDownToLine />, run: go("bottom") }] : []),
      ...priorities(go, x.high < x.count, x.high > 0),
      ...(x.waiting > 1 ? [{ label: t("Sort by chapter"), icon: <ListOrdered />, run: go("sort") }] : []),
      ...(x.count > x.failed + x.paused ? [{ label: t("Pause"), icon: <Pause />, run: go("pause") }] : []),
      ...(x.paused ? [{ label: t("Resume"), icon: <Play />, run: go("resume") }] : []),
      openTitle(x.seriesId),
      { label: t("Remove from the queue"), icon: <Trash2 />, danger: true, run: go("remove") },
    ];
  };
  const chapters = (n: number) => n === 1 ? t("1 chapter") : t("{count} chapters", { count: n.toLocaleString() });
  const pause: RowAction = { label: t("Pause queue"), icon: <Pause />, main: true, items: [
    { label: t("for 1 hour"), run: () => pauseAll(60) },
    { label: t("for 6 hours"), run: () => pauseAll(360) },
    { label: t("for 24 hours"), run: () => pauseAll(1440) },
    { label: t("until resumed"), run: () => pauseAll(0) },
  ] };

  return (
    <>
      {state?.paused && (
        <div role="status" className="mb-3 flex flex-wrap items-center gap-3 rounded-lg border border-warn/40 bg-warn/10 px-4 py-2.5 text-sm">
          <Pause className="size-4 shrink-0 text-warn" />
          <span className="flex-1">
            <span className="font-medium">{t("Queue paused")}</span>{" "}
            <span className="text-muted">
              {state.pausedUntil ? t("until {time}", { time: new Date(state.pausedUntil).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) }) : t("until you resume")}
              {counts?.queued ? `, ${t("{count} waiting", { count: counts.queued })}` : ""}
            </span>
          </span>
          {manage && <Button variant="primary" icon={<Play className="size-4" />} onClick={() => pauseAll()}>{t("Resume queue")}</Button>}
        </div>
      )}
      {mode === "processing" && state?.processingWait === "worker" && (
        <p className="mb-3 text-sm text-warn">{t("Waiting for a worker: processing runs on workers and none with the encode role is online")}</p>
      )}
      {state?.quiet?.windows?.length ? (
        <p className="mb-3 text-sm text-warn">
          {t("Quiet hours ({hours}): {effects}", {
            hours: state.quiet.windows.join(", "),
            effects: [state.quiet.pauseDownloads && t("downloads paused"), state.quiet.pauseProcessing && t("processing paused"), state.quiet.throttle && t("{percent} throttling", { percent: state.quiet.throttle })].filter(Boolean).join(", "),
          })}
        </p>
      ) : null}
      <DataList
        view={view}
        source={source}
        rowKey={(j) => String(j.id)}
        rowTitle={(j) => String(j.seriesId)}
        seriesName={(j) => j.seriesTitle}
        coverOf={(j) => j.seriesId}
        label={name}
        count={chapters}
        filters={filters}
        placeholder={view.phone ? t("Find a title or chapter") : undefined}
        actions={rowActions}
        pageActions={manage && !state?.paused ? [pause] : []}
        bulk={manage ? ({ keys, clear }) => {
          const ids = keys.map(Number);
          const go = (a: Action) => () => run(a, ids, a === "remove" ? clear : undefined);
          return [
            { label: t("Move"), icon: <ListOrdered />, items: [...moves(go), { label: t("Sort by chapter"), icon: <ListOrdered />, run: go("sort"), disabled: ids.length < 2 }] },
            { label: t("Priority"), icon: <ChevronsUp />, items: priorities(go, true, true) },
            { label: t("Pause"), icon: <Pause />, run: go("pause") },
            { label: t("Resume"), icon: <Play />, run: go("resume") },
            { label: t("Retry"), icon: <RotateCw />, run: go("retry") },
            { label: t("Blocklist"), icon: <Ban />, run: () => setConfirm({ action: "blocklist", ids, done: clear }) },
            { label: t("Remove"), icon: <Trash2 />, danger: true, run: () => setConfirm({ action: "remove", ids, done: clear }) },
          ];
        } : undefined}
        titles={{
          items: ordered.map((x) => ({ id: String(x.seriesId), seriesId: x.seriesId, title: x.title, count: x.count, note: x.failed ? <span className="text-err">{capital(nowText(x))}</span> : capital(nowText(x)), section: chosen.by ? undefined : sections()[x.failed ? 0 : x.running ? 1 : 2] })),
          loading: titlesOf.isLoading,
          current: one,
          choose,
          summary: `${t("{count} titles", { count: ordered.length })}, ${chapters(source.found)}`,
          sort: { label: t("Sort: {order}", { order: chosen.label }), items: orders.map((o) => ({ label: capital(o.label), run: () => setOrder(o.id) })) },
          sub: (item) => [chapters(item.count), byId.has(item.id) && nowText(byId.get(item.id)!)].filter(Boolean).join(", "),
          actions: titleActions,
          keys: (id) => loadKeys(source.search.q, id),
        }}
        empty={<EmptyState title={t("Queue is empty")}>{t("New chapters are queued automatically when a monitored series gets an update.")}</EmptyState>}
      />
      <Confirm
        open={!!confirm}
        title={confirm?.action === "blocklist" ? t("Remove and blocklist") : t("Remove from the queue")}
        danger
        confirmLabel={confirm?.action === "blocklist" ? t("Remove and blocklist") : t("Remove")}
        message={
          confirm?.action === "blocklist"
            ? t("Remove {count} entries and blocklist their releases? Other sources may be tried.", { count: confirm.ids.length })
            : confirm?.ids.length === 1 ? t("Remove this entry from the queue?") : t("Remove {count} entries from the queue?", { count: confirm?.ids.length ?? 0 })
        }
        onConfirm={async () => {
          if (confirm) await run(confirm.action, confirm.ids, confirm.done);
          setConfirm(null);
        }}
        onClose={() => setConfirm(null)}
      />
    </>
  );
}

const Two = ({ top, under }: { top: ReactNode; under?: ReactNode }) => <><div className="max-w-52 truncate">{top}</div>{under && <div className="max-w-52 truncate text-xs text-muted">{under}</div>}</>;

function JobStatus({ job, status, live, short }: { job: Job; status: string; live?: LiveProgress; short?: boolean }) {
  const priority = priorityText(job) && <Badge tone="warn">{priorityText(job)}</Badge>;
  if (short) return <span className="inline-flex flex-wrap gap-1"><Badge tone={statusTone(status)}>{statusLabel(status)}</Badge>{priority}</span>;
  const tried = job.attempt > 0 && (job.status === "failed" ? t("Tried {count} times.", { count: job.attempt + 1 }) : isPending(job) ? t("Tried {count} times.", { count: job.attempt }) : "");
  if (isRunning(job)) {
    return (
      <div className="max-w-56">
        <div className="text-xs text-info">{statusLabel(status)}{job.worker && <span className="text-muted"> · {job.worker}</span>}{priority && <span className="ml-1.5">{priority}</span>}</div>
        <Progress value={live ? (live.total > 0 ? (live.done / live.total) * 100 : 0) : job.progress} tone="accent" />
        <div className="mt-0.5 text-xs text-muted">{live ? describe(live) : t("{done} of {total} pages", { done: job.pagesDone, total: job.pagesTotal })}</div>
      </div>
    );
  }
  return (
    <>
      <Badge tone={statusTone(status)}>{statusLabel(status)}</Badge>
      {job.isUpgrade && <span className="ml-1.5"><Badge tone="info">{t("upgrade")}</Badge></span>}
      {isComparison(job) && <span className="ml-1.5"><Badge tone="info">{t("model comparison")}</Badge></span>}
      {priority && <span className="ml-1.5">{priority}</span>}
      {(job.error || tried) && <div className={`mt-0.5 line-clamp-2 max-w-72 break-words text-xs ${job.status === "failed" ? "text-err" : "text-warn"}`} title={job.error}>{[job.error, tried].filter(Boolean).join(" ")}</div>}
    </>
  );
}
