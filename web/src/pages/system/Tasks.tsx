import { label, t } from "../../lib/i18n/core";
import { commandStatus, taskName } from "../../lib/names";
import { useState, type ReactNode } from "react";
import clsx from "clsx";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Clock, History, Pause, Play } from "lucide-react";
import { Link } from "react-router";
import { api, unwrap, type S } from "../../api/client";
import { usePushCommand, useTasks } from "../../api/queries";
import type { RowAction } from "../../components/list/actions";
import { DataList } from "../../components/list/DataList";
import { Badge, Button, EmptyState, Switch } from "../../components/ui";
import { useDocumentTitle } from "../../lib/documentTitle";
import { relative } from "../../lib/format";
import { useListView, useLocalList, type Column } from "../../lib/listView";
import { useToast } from "../../lib/toast";
import { EditScheduleModal, TaskHistoryDrawer } from "./TaskDialogs";
import { intervalText, runDuration, runTime, scheduleText } from "./taskSchedule";

type Task = S["TaskInfo"];

// commands that need to be told what to work on (a series, an import, a
// folder), which the page they belong to does; started from here they only
// fail. UpscaleExisting is the old name of ProcessExisting.
const needsBody = new Set([
  "RefreshSeries", "UpscaleExisting", "MoveSeries", "RenameFiles", "RestoreProgress", "MoveRootFolder",
  "RequestImportedTitles", "PlaceImportedProgress", "MapImport", "InstallImportExtensions", "RunImport",
  "InstallSoundPack", "ImportSoundFolder", "SeriesSources", "SwitchSourceModule",
]);

// a line under a schedule that says what else decides when the work happens
const scheduleNotes: Record<string, () => string> = {
  RefreshSources: () => t("Each series still follows its own check interval"),
  SyncReadProgress: () => t("Same setting as Settings › Reader sync"),
};

/** useTaskActions pauses, resumes and runs tasks, refreshing the list afterwards. */
export function useTaskActions() {
  const qc = useQueryClient();
  const toast = useToast();
  const push = usePushCommand();
  const pause = useMutation({
    mutationFn: ({ name, paused }: { name?: string; paused: boolean }) => {
      if (!name) return unwrap(paused ? api.POST("/api/v1/system/tasks/pause-all") : api.POST("/api/v1/system/tasks/resume-all"));
      const path = { params: { path: { name } } };
      return unwrap(paused ? api.POST("/api/v1/system/tasks/{name}/pause", path) : api.POST("/api/v1/system/tasks/{name}/resume", path));
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["tasks"] }),
    onError: (e) => toast.fromError(e, t("Could not change the task")),
  });
  const run = (name: string) =>
    push.mutate({ name, label: t("{task} queued", { task: taskName(name) }) }, { onSettled: () => qc.invalidateQueries({ queryKey: ["tasks"] }) });
  return { pause, run };
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const failedRun = (task: Task) => !!task.lastRun && task.lastRun.status !== "completed";
const lastError = (task: Task) => (task.lastRun ? task.lastRun.error || task.lastRun.message || commandStatus(task.lastRun.status) : "");
const lastTime = (task: Task) => (task.lastRun?.endedAt ? relative(task.lastRun.endedAt) : t("Never run"));

function LastRun({ task }: { task: Task }) {
  if (task.running) {
    return <Two top={<Badge tone="info">{task.running.status === "queued" ? t("Queued") : t("Running")}</Badge>} under={task.running.message} />;
  }
  if (!task.lastRun) return <span className="text-muted">{t("Never run")}</span>;
  return (
    <Two
      top={<span title={runTime(task.lastRun.endedAt, task.timezone)}>{lastTime(task)}</span>}
      under={failedRun(task) ? <span className="text-err" title={lastError(task)}>{t("Failed: {error}", { error: lastError(task) })}</span> : t("took {duration}", { duration: runDuration(task.lastRun.durationMs) })}
    />
  );
}

/** Two is a value with a quieter line under it. */
const Two = ({ top, under }: { top: ReactNode; under?: ReactNode }) => (
  <span className="block min-w-0"><span className="block whitespace-nowrap">{top}</span>{under && <span className="block max-w-72 truncate text-xs text-muted">{under}</span>}</span>
);

function nextText(task: Task) {
  if (task.paused) return t("Paused");
  if (task.running) return t("After this run");
  return task.nextRuns?.[0] ? relative(task.nextRuns[0]) : "";
}

export function TasksPage() {
  const { data, isLoading, error } = useTasks();
  const { pause, run } = useTaskActions();
  const [editing, setEditing] = useState<string | null>(null);
  const [history, setHistory] = useState<string | null>(null);
  const scheduled = (data ?? []).filter((x) => x.scheduled);
  const onDemand = (data ?? []).filter((x) => !x.scheduled && !needsBody.has(x.name));
  const allPaused = scheduled.length > 0 && scheduled.every((x) => x.paused);
  const pausedCount = scheduled.filter((x) => x.paused).length;
  const runningCount = scheduled.filter((x) => x.running).length;
  const housekeeping = scheduled.find((x) => x.name === "Housekeeping");
  const editTask = data?.find((x) => x.name === editing);
  const historyTask = data?.find((x) => x.name === history);
  useDocumentTitle(t("Tasks"));

  const name: Column<Task> = { id: "task", label: t("Task"), text: (x) => taskName(x.name), cell: (x) => <><span className={x.paused ? "text-muted" : undefined}>{taskName(x.name)}</span><span className="block text-xs font-normal text-muted">{label(x.description)}</span></>, sort: (x) => taskName(x.name) };
  const last: Column<Task> = { id: "last", label: t("Last run"), alone: true, text: (x) => (x.running ? t("Running") : failedRun(x) ? t("last run failed") : x.lastRun ? t("last run {when}", { when: lastTime(x) }) : t("Never run")), cell: (x) => <LastRun task={x} />, tone: (x) => (x.running ? "text-info" : failedRun(x) ? "text-err" : undefined), sort: (x) => x.lastRun?.endedAt, desc: true };
  const more: Column<Task>[] = [
    { id: "took", label: t("How long it took"), text: (x) => (x.lastRun ? runDuration(x.lastRun.durationMs) : ""), sort: (x) => x.lastRun?.durationMs, desc: true, className: "whitespace-nowrap" },
    { id: "result", label: t("Last result"), text: (x) => (x.lastRun ? capitalize(commandStatus(x.lastRun.status)) : ""), sort: (x) => x.lastRun?.status },
    { id: "message", label: t("Last message"), text: (x) => (x.lastRun ? x.lastRun.error || x.lastRun.message : ""), className: "max-w-xs text-xs" },
  ];
  const onDemandView = useListView<Task>({ id: "tasks-on-demand", param: "", columns: [name, last, ...more], shown: ["last"] });
  const view = useListView<Task>({
    id: "tasks",
    param: "",
    columns: [
      name,
      { id: "schedule", label: t("Schedule"), text: (x) => scheduleText(x.schedule), cell: (x) => <><span className={clsx("flex items-center gap-2 whitespace-nowrap", x.paused && "text-muted")}>{scheduleText(x.schedule)}{x.custom && <Badge tone="info">{t("Custom")}</Badge>}</span>{scheduleNotes[x.name] && <span className="block text-xs text-muted">{scheduleNotes[x.name]()}</span>}</>, sort: (x) => x.schedule?.intervalMinutes || 1440 },
      last,
      { id: "next", label: t("Next run"), alone: true, text: (x) => (x.paused || x.running ? nextText(x) : t("next {when}", { when: nextText(x) })), cell: (x) => (x.paused ? <Badge tone="warn">{t("Paused")}</Badge> : <span className={clsx("whitespace-nowrap", x.running && "text-muted")} title={runTime(x.nextRuns?.[0], x.timezone)}>{nextText(x)}</span>), tone: (x) => (x.paused ? "text-warn" : undefined), sort: (x) => (x.paused ? "" : x.nextRuns?.[0]) },
      ...more,
      { id: "after", label: t("Runs after that"), text: (x) => (x.nextRuns ?? []).slice(1, 3).map((r) => runTime(r, x.timezone)).join(", "), className: "whitespace-nowrap" },
      { id: "usual", label: t("Usual schedule"), text: (x) => scheduleText(x.defaultSchedule), className: "whitespace-nowrap" },
      { id: "shortest", label: t("Shortest interval"), text: (x) => (x.minIntervalMinutes ? intervalText(x.minIntervalMinutes) : ""), sort: (x) => x.minIntervalMinutes, className: "whitespace-nowrap" },
      { id: "zone", label: t("Time zone"), text: (x) => x.timezone },
    ],
    shown: ["schedule", "last", "next"],
  });
  const lists = { loading: isLoading, error, rowKey: (x: Task) => x.name };
  const source = useLocalList(view, { ...lists, rows: data && scheduled });
  const onDemandSource = useLocalList(onDemandView, { ...lists, rows: data && onDemand });
  const start = (task: Task): RowAction => ({ label: task.running ? t("Running") : t("Run now"), icon: <Play />, main: true, disabled: !!task.running, run: () => run(task.name) });
  const past = (task: Task): RowAction => ({ label: t("Run history"), icon: <History />, run: () => setHistory(task.name) });

  return (
    <>
      {housekeeping?.paused && (
        <div role="status" className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-warn/40 bg-warn/10 px-3 py-2.5 text-sm">
          <Pause className="size-4 shrink-0 text-warn" />
          <span className="min-w-0 flex-1">{t("Housekeeping is paused, so the recycle bin, old commands and caches are not purged.")}</span>
          <Button size="sm" onClick={() => pause.mutate({ name: "Housekeeping", paused: false })}>{t("Resume")}</Button>
        </div>
      )}
      <DataList
        view={view}
        source={source}
        search={false}
        fill={false}
        className="mb-6"
        intro={<>{t("What the server does by itself, and what you can start.")} <Link to="/settings/schedule" className="text-accent-2 hover:underline">{t("Quiet hours")}</Link></>}
        section={{ title: t("Scheduled"), note: [t("{count} tasks", { count: scheduled.length }), pausedCount > 0 && t("{count} paused", { count: pausedCount }), runningCount > 0 && t("{count} running", { count: runningCount })].filter(Boolean).join(", ") }}
        lead={{ label: t("On"), cell: (task) => <Switch checked={!task.paused} onChange={(on) => pause.mutate({ name: task.name, paused: !on })} label={<span className="sr-only">{t("Run {task} on schedule", { task: taskName(task.name) })}</span>} /> }}
        rowKey={lists.rowKey}
        label={t("Scheduled")}
        count={(n) => t("{count} tasks", { count: n })}
        actions={(task) => [
          start(task),
          ...(view.phone ? [{ label: task.paused ? t("Resume") : t("Pause"), icon: task.paused ? <Play /> : <Pause />, run: () => pause.mutate({ name: task.name, paused: !task.paused }) }] : []),
          { label: t("Edit schedule"), icon: <Clock />, run: () => setEditing(task.name) },
          past(task),
        ]}
        pageActions={scheduled.length > 0 ? [{ label: allPaused ? t("Resume all") : t("Pause all scheduled"), icon: allPaused ? <Play /> : <Pause />, main: true, disabled: pause.isPending && !pause.variables?.name, run: () => pause.mutate({ paused: !allPaused }) }] : []}
        empty={<EmptyState title={t("No tasks")} />}
      />
      {onDemand.length > 0 && (
        <DataList
          view={onDemandView}
          source={onDemandSource}
          search={false}
          fill={false}
          section={{ title: t("On demand"), note: t("Runs only when you start it") }}
          rowKey={lists.rowKey}
          label={t("On demand")}
          count={(n) => t("{count} tasks", { count: n })}
          actions={(task) => (onDemandView.phone ? [start(task)] : [start(task), past(task)])}
          empty={null}
        />
      )}
      {editTask && <EditScheduleModal task={editTask} onClose={() => setEditing(null)} />}
      {historyTask && (
        <TaskHistoryDrawer
          task={historyTask}
          onClose={() => setHistory(null)}
          onEdit={() => {
            setEditing(historyTask.name);
            setHistory(null);
          }}
          onRun={() => run(historyTask.name)}
        />
      )}
    </>
  );
}
