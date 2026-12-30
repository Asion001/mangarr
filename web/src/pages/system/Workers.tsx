import { label as translateLabel, t } from "../../lib/i18n/core";
import { workerJob } from "../../lib/names";
import { useState } from "react";
import clsx from "clsx";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, Copy, Plus, Trash2 } from "lucide-react";
import { api, unwrap, type ModuleResource, type S } from "../../api/client";
import { useModules } from "../../api/queries";
import { DataList } from "../../components/list/DataList";
import { Badge, Button, Card, ErrorBox, Field, IconButton, Input, Loading, Modal, Select, Switch } from "../../components/ui";
import { useDocumentTitle } from "../../lib/documentTitle";
import { useListView, useLocalList, type Column } from "../../lib/listView";
import { bytes, relative } from "../../lib/format";
import { useToast } from "../../lib/toast";
import { useSettingsDoc } from "../settings/useSettingsDoc";
import { runDuration } from "./taskSchedule";
import { describeRoute, routeAnchor, UpscaleRoutes, type RouteTarget } from "./UpscaleRoutes";

type Worker = S["WorkerResource"];
type Downloads = S["Downloads"];
type UpscaleModel = { name: string; description?: string };

const roles = [
  { key: "download", label: "Download", help: "Fetches chapters from their source and uploads the pages here" },
  { key: "upscale", label: "Upscale", help: "Runs the upscaler on pages" },
  { key: "encode", label: "Encode", help: "Processes downloaded pages (resize, split, upscale, re-encode) when the server runs with MANGARR_PROCESSING=workers" },
  { key: "moods", label: "Moods", help: "Finds soundtrack moods in pages with an image model (needs ONNX Runtime: the worker downloads and the full image have it)" },
];

/** modelsOf reads the upscaling models a worker said it has when it last dialled in. */
function modelsOf(w: Worker): UpscaleModel[] {
  const list = (w.info as { models?: unknown } | undefined)?.models;
  return Array.isArray(list) ? list.filter((m): m is UpscaleModel => typeof (m as UpscaleModel)?.name === "string") : [];
}

/**
 * WorkersPage lists every machine that does work for this server, this
 * server included, in one priority order.
 */
export function WorkersPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const limits = useSettingsDoc<Downloads>("downloads");
  const { data: engines } = useModules("upscale");
  const { data, isLoading, error } = useQuery({
    queryKey: ["workers"],
    queryFn: () => unwrap(api.GET("/api/v1/workers")),
    refetchInterval: 15000,
  });
  const [adding, setAdding] = useState(false);
  const [issued, setIssued] = useState<{ name: string; key: string } | null>(null);
  const [removing, setRemoving] = useState<Worker | null>(null);
  const { data: status } = useQuery({ queryKey: ["system-status"], queryFn: () => unwrap(api.GET("/api/v1/system/status")) });

  // the built-in upscaler is this server's upscale role; the "workers"
  // module only hands batches to the machines listed here
  const local = engines?.find((e) => e.implementation === "local");
  const pool = engines?.find((e) => e.implementation === "workers");
  // a server started with MANGARR_MODE=server never upscales itself, even
  // with a built-in upscaler left over from an integrated run
  const localUsable = !!local && status?.mode !== "server";
  const { data: localInfo } = useQuery({
    queryKey: ["upscaler-info", local?.id],
    queryFn: () => unwrap(api.GET("/api/v1/modules/{id}/upscaler-info", { params: { path: { id: local!.id } } })),
    enabled: !!local?.enabled,
    retry: false,
  });
  const routes = limits.value?.upscaleRoutes ?? [];
  const targets: RouteTarget[] = [
    ...(localUsable ? [{ id: -1, name: t("This server"), models: localInfo?.models ?? [] }] : []),
    ...(data ?? []).filter((w) => w.roles.includes("upscale")).map((w) => ({ id: w.id, name: w.name, models: modelsOf(w) })),
  ];
  const routedTo = (id: number) => routes.map((r, i) => ({ r, i })).filter(({ r }) => r.target === id);

  const reload = () => qc.invalidateQueries({ queryKey: ["workers"] });
  const updateEngine = async (engine: ModuleResource, patch: { enabled?: boolean; priority?: number; model?: string }) => {
    try {
      await unwrap(api.PUT("/api/v1/modules/{id}", {
        params: { path: { id: engine.id } },
        body: {
          kind: "upscale",
          implementation: engine.implementation,
          name: engine.name,
          enabled: patch.enabled ?? engine.enabled,
          priority: patch.priority ?? engine.priority,
          tags: engine.tags,
          events: engine.events,
          settings: patch.model === undefined ? engine.settings : { ...engine.settings, model: patch.model },
        },
      }));
      qc.invalidateQueries({ queryKey: ["modules", "upscale"] });
      qc.invalidateQueries({ queryKey: ["upscaler-info"] });
    } catch (e) {
      toast.fromError(e, t("Could not update this server"));
    }
  };
  const update = async (w: Worker, body: { enabled?: boolean; roles?: string[]; priority?: number; concurrent?: number; pageConcurrency?: number; upscaleModel?: string }) => {
    try {
      await unwrap(api.PUT("/api/v1/workers/{id}", { params: { path: { id: w.id } }, body }));
      reload();
    } catch (e) {
      toast.fromError(e, t("Could not update the worker"));
    }
  };

  // everything that works for this server, itself first
  const off = (limits.value?.maxLocalTasks ?? 0) < 0;
  const remote = status?.processing === "workers";
  const upscaler = localUsable && !remote ? local : undefined;
  const machines: Machine[] = [
    {
      id: -1, name: t("This server"), online: !off, enabled: !off, version: status?.version ?? "", platform: "",
      roles: off ? [] : ["download", ...(upscaler?.enabled ? ["upscale"] : []), ...(remote ? [] : ["encode"])],
      priority: upscaler?.priority, tasks: off ? undefined : limits.value?.maxLocalTasks ?? undefined, pages: limits.value?.pageConcurrency,
      model: upscaler ? String(upscaler.settings?.model ?? "") : undefined, models: localInfo?.models ?? [],
      gpu: (upscaler && localInfo?.devices?.join(", ")) || "", error: upscaler?.error,
    },
    ...(data ?? []).map((w): Machine => ({
      id: w.id, name: w.name, online: w.online, enabled: w.enabled, version: w.version, platform: w.platform, roles: w.roles,
      priority: w.priority, tasks: w.concurrent, pages: w.pageConcurrency, model: w.roles.includes("upscale") ? w.upscaleModel : undefined, models: modelsOf(w),
      gpu: gpuOf(w), worker: w,
    })),
  ];
  const [open, setOpen] = useState<number>();
  const save = async (m: Machine, d: Draft) => {
    if (m.worker) {
      const w = m.worker;
      await update(w, {
        ...(d.priority !== w.priority && { priority: d.priority }),
        ...(d.tasks !== w.concurrent && { concurrent: d.tasks }),
        ...(d.pages !== w.pageConcurrency && { pageConcurrency: d.pages }),
        ...(d.model !== w.upscaleModel && { upscaleModel: d.model }),
        ...([...d.roles].sort().join() !== [...w.roles].sort().join() && { roles: d.roles }),
      });
    } else {
      const upscales = d.roles.includes("upscale");
      if (upscaler && (upscales !== upscaler.enabled || d.priority !== upscaler.priority || d.model !== m.model)) await updateEngine(upscaler, { enabled: upscales, priority: d.priority, model: d.model });
      if (limits.value && (d.pages !== m.pages || (!off && d.tasks !== m.tasks))) await limits.save({ ...limits.value, pageConcurrency: d.pages, ...(!off && { maxLocalTasks: d.tasks }) });
    }
    setOpen(undefined);
  };
  const switchOn = (m: Machine, on: boolean) => (m.worker ? update(m.worker, { enabled: on }) : limits.value && limits.save({ ...limits.value, maxLocalTasks: on ? 0 : -1 }));
  const state = (m: Machine) => (m.online ? t("online") : m.worker ? (m.worker.lastSeenAt ? t("offline, seen {when}", { when: relative(m.worker.lastSeenAt) }) : t("never seen")) : t("switched off"));
  const doing = (m: Machine) => {
    const busy = m.worker?.busy ?? [];
    return busy.length ? t("{count} tasks", { count: busy.length }) : "";
  };
  const recent = (w: Worker, all?: boolean) => ({ tasks: all ? w.tasksDone : w.recent.tasks, failed: all ? w.tasksFailed : w.recent.failed });
  const number = (id: string, label: string, get: (w: Worker) => number, show: (n: number) => string = (n) => n.toLocaleString()): Column<Machine> => ({
    id, label, text: (m) => (m.worker ? show(get(m.worker)) : ""), sort: (m) => m.worker && get(m.worker), desc: true, right: true, className: "whitespace-nowrap",
  });
  const columns: Column<Machine>[] = [
    {
      id: "worker", label: t("Worker"), text: (m) => m.name, sort: (m) => m.name,
      cell: (m) => (
        <span className="flex items-center gap-2.5">
          <span aria-hidden className={clsx("size-2 shrink-0 rounded-full", m.online ? "bg-ok" : "bg-border")} />
          <span className="min-w-0">
            <span className="block whitespace-nowrap">{m.name}</span>
            <span className="block text-xs font-normal text-muted">{[state(m), m.version, !m.worker && m.gpu].filter(Boolean).join(", ")}</span>
            {m.error && <span className="block text-xs font-normal text-err">{m.error}</span>}
            {m.worker?.updateTo && <Badge tone="warn" title={t("A desktop worker updates itself when automatic updates are on; a container needs its image updated.")}>{t("Update to") + " " + m.worker.updateTo}</Badge>}
          </span>
        </span>
      ),
    },
    { id: "does", label: t("Does"), text: (m) => m.roles.map(roleName).join(", "), cell: (m) => <span className="flex flex-wrap gap-1">{m.roles.map((r) => <Badge key={r} tone="info">{roleName(r)}</Badge>)}</span> },
    { id: "now", label: t("Doing now"), text: (m) => doing(m) || state(m), cell: (m) => (m.worker?.busy?.length ? <BusyList busy={m.worker.busy} /> : <span className="text-muted">{m.worker && m.online ? t("idle") : "—"}</span>) },
    {
      id: "day", label: t("Last 24 hours"), sort: (m) => m.worker?.recent.tasks, desc: true, className: "whitespace-nowrap",
      text: (m) => (m.worker ? t("{count} tasks", { count: recent(m.worker).tasks }) : ""),
      cell: (m) => (m.worker?.recent.tasks ? (
        <><span className="block">{t("{count} tasks", { count: m.worker.recent.tasks.toLocaleString() })}</span><span className={clsx("block text-xs", m.worker.recent.failed ? "text-err" : "text-muted")}>{m.worker.recent.failed ? t("{count} failed", { count: m.worker.recent.failed }) : bytes(m.worker.recent.bytesIn)}</span></>
      ) : <span className="text-muted">—</span>),
    },
    { id: "limits", label: t("Limits"), text: (m) => [tasksText(m.tasks), pagesText(m.pages)].filter(Boolean).join(", "), cell: (m) => <><span className="block">{tasksText(m.tasks)}</span><span className="block text-xs text-muted">{pagesText(m.pages)}</span></>, className: "whitespace-nowrap" },
    { id: "priority", label: t("Priority"), text: (m) => (m.priority === undefined ? "" : String(m.priority)), sort: (m) => m.priority, right: true },
    { id: "on", label: t("On"), text: (m) => (m.enabled ? "" : t("switched off")), tone: () => "text-warn", cell: (m) => <Switch checked={m.enabled} disabled={!m.worker && !limits.value} onChange={(on) => void switchOn(m, on)} label={<span className="sr-only">{t("Use {name}", { name: m.name })}</span>} /> },
    { id: "version", label: t("Version"), text: (m) => m.version, sort: (m) => m.version, className: "whitespace-nowrap" },
    { id: "update", label: t("Update ready"), text: (m) => m.worker?.updateTo ?? "", sort: (m) => m.worker?.updateTo },
    { id: "platform", label: t("Platform"), text: (m) => m.platform, sort: (m) => m.platform },
    { id: "gpu", label: t("Graphics card"), text: (m) => m.gpu, sort: (m) => m.gpu },
    { id: "seen", label: t("Last seen"), text: (m) => (m.worker?.lastSeenAt ? relative(m.worker.lastSeenAt) : ""), sort: (m) => m.worker?.lastSeenAt, desc: true, className: "whitespace-nowrap" },
    { id: "address", label: t("Address"), text: (m) => m.worker?.lastIp ?? "", sort: (m) => m.worker?.lastIp },
    { id: "model", label: t("Upscale model"), text: (m) => (m.model === undefined ? "" : m.model || t("Profile's model")), sort: (m) => m.model },
    number("failed", t("Failed, 24 hours"), (w) => w.recent.failed),
    number("pages", t("Pages, 24 hours"), (w) => w.recent.pages),
    number("in", t("Received, 24 hours"), (w) => w.recent.bytesIn, bytes),
    number("out", t("Sent, 24 hours"), (w) => w.recent.bytesOut, bytes),
    number("busy", t("Busy, 24 hours"), (w) => w.recent.seconds, (n) => runDuration(n * 1000)),
    number("alltasks", t("Tasks, all time"), (w) => w.tasksDone),
    number("allfailed", t("Failed, all time"), (w) => w.tasksFailed),
    number("allpages", t("Pages, all time"), (w) => w.pagesDone),
    number("allin", t("Received, all time"), (w) => w.bytesIn, bytes),
    number("allout", t("Sent, all time"), (w) => w.bytesOut, bytes),
    number("allbusy", t("Busy, all time"), (w) => w.busySeconds, (n) => runDuration(n * 1000)),
    { id: "added", label: t("Added"), text: (m) => (m.worker ? relative(m.worker.createdAt) : ""), sort: (m) => m.worker?.createdAt, desc: true, className: "whitespace-nowrap" },
  ];
  const view = useListView<Machine>({ id: "workers", param: "", columns, shown: ["does", "now", "day", "limits", "priority", "on"], phoneShown: ["does", "now", "on"] });
  const source = useLocalList(view, { rows: data && machines, rowKey: (m) => String(m.id), loading: isLoading, error });
  useDocumentTitle(t("Workers"));
  const form = (m: Machine, close: () => void, phone = false) => (
    <MachineForm
      key={m.id}
      machine={m}
      phone={phone}
      routed={routedTo(m.id)}
      roles={roles.map((r) => (m.worker ? r : { ...r, fixed: r.key !== "upscale" || !upscaler || off, help: r.key === "moods" ? r.help : serverHelp(r.key, remote, status?.mode === "server", !!upscaler) })).filter((r) => m.worker || r.key !== "moods")}
      note={m.worker ? undefined : off ? t("Switched off: downloads and processing wait for the workers") : t("Takes what no worker takes. A worker with a lower priority number goes first.")}
      onSave={(d) => save(m, d)}
      onSwitch={(on) => void switchOn(m, on)}
      onRemove={m.worker && (() => setRemoving(m.worker!))}
      onClose={close}
    />
  );

  return (
    <>
      {pool && !pool.enabled && (
        <div className="mb-3 flex flex-wrap items-center gap-3 rounded-lg border border-warn/40 bg-warn/10 px-3 py-2 text-sm">
          <span className="flex-1">{t("Upscaling on remote workers is switched off, so only this server upscales.")}</span>
          <Button size="sm" onClick={() => updateEngine(pool, { enabled: true })}>{t("Switch on")}</Button>
        </div>
      )}
      <DataList
        view={view}
        source={source}
        search={false}
        fill={false}
        rowKey={(m) => String(m.id)}
        label={t("Workers")}
        intro={t("Machines that download, upscale and encode for this server")}
        count={(n) => t("{count} workers", { count: n })}
        actions={(m) => [{ label: open === m.id ? t("Close {name}", { name: m.name }) : t("Edit {name}", { name: m.name }), icon: open === m.id ? <ChevronDown /> : <ChevronRight />, run: () => setOpen(open === m.id ? undefined : m.id) }]}
        tint={(m) => open === m.id}
        detail={(m) => (open === m.id ? form(m, () => setOpen(undefined)) : undefined)}
        rowSheet={(m, close) => form(m, close, true)}
        pageActions={[{ label: t("Add worker"), icon: <Plus />, main: true, primary: true, run: () => setAdding(true) }]}
        empty={null}
      />
      {data && data.length === 0 && (
        <p className="mt-3 text-sm text-muted">{t("A worker is the same mangarr image started with") + " "}<code>MANGARR_MODE=worker</code>{t(", a server address and a key from here. It dials in and asks for work, so it needs no port of its own.")}</p>
      )}
      <UpscaleRoutes
        routes={routes}
        targets={targets}
        onChange={(upscaleRoutes) => limits.patch({ upscaleRoutes })}
        onSave={() => limits.save()}
        saving={limits.saving}
        disabled={!limits.value}
      />
      <Card
        title={t("Worker concurrency")}
        className="mt-6"
        actions={<Button size="sm" loading={limits.saving} disabled={!limits.value} onClick={() => limits.save()}>{t("Save")}</Button>}
      >
        {limits.isLoading && <Loading />}
        {limits.error && <ErrorBox error={limits.error} />}
        {limits.value && (
          <div className="grid gap-4 md:grid-cols-3">
            <Field label={t("Chapter files processed at once")} help={t("Shared by this server and the remote workers.")}>
              <Input type="number" min={1} value={limits.value.maxConcurrentProcessing} onChange={(e) => limits.patch({ maxConcurrentProcessing: Number(e.target.value) })} />
            </Field>
            <Field label={t("Tasks across all remote workers")}>
              <Input type="number" min={1} value={limits.value.maxWorkerTasks} onChange={(e) => limits.patch({ maxWorkerTasks: Number(e.target.value) })} />
            </Field>
            <Field label={t("Default tasks per worker")} help={t("Per-worker overrides can be set above. 0 uses the default.")}>
              <Input type="number" min={1} value={limits.value.maxConcurrentPerWorker} onChange={(e) => limits.patch({ maxConcurrentPerWorker: Number(e.target.value) })} />
            </Field>
            <div className="md:col-span-3">
              <Switch
                checked={limits.value.workerUpdates}
                onChange={(v) => limits.patch({ workerUpdates: v })}
                label={t("Update workers with this server")}
              />
              <p className="mt-1 text-xs text-muted">{t("Workers on an earlier build are told about this one. Desktop workers finish what they hold, update themselves and restart; containers only report it.")}</p>
            </div>
          </div>
        )}
      </Card>
      {adding && (
        <AddWorker
          onClose={() => setAdding(false)}
          onCreated={(name, key) => {
            setAdding(false);
            setIssued({ name, key });
            reload();
          }}
        />
      )}
      {issued && <IssuedKey name={issued.name} value={issued.key} onClose={() => setIssued(null)} />}
      {removing && (
        <Modal
          open
          onClose={() => setRemoving(null)}
          title={t("Remove {name}?", { name: removing.name })}
          footer={
            <>
              <Button onClick={() => setRemoving(null)}>{t("Cancel")}</Button>
              <Button
                variant="danger"
                onClick={async () => {
                  try {
                    await unwrap(api.DELETE("/api/v1/workers/{id}", { params: { path: { id: removing.id } } }));
                    reload();
                  } catch (e) {
                    toast.fromError(e);
                  }
                  setRemoving(null);
                }}
              >{t("Remove")}</Button>
            </>
          }
        >
          <p className="text-sm text-muted">{t("Its key stops working at once. Anything it is doing now is given to another worker or run here.")}</p>
        </Modal>
      )}
    </>
  );
}

/** Machine is a row of the list: this server (id -1, no worker) or a worker. What doesn't apply to it is undefined. */
type Machine = {
  id: number;
  name: string;
  online: boolean;
  enabled: boolean;
  version: string;
  platform: string;
  roles: string[];
  priority?: number;
  /** tasks at once; 0 is the usual number */
  tasks?: number;
  pages?: number;
  /** model is the upscaling model, "" the profile's */
  model?: string;
  models: UpscaleModel[];
  gpu: string;
  error?: string;
  worker?: Worker;
};
type Draft = { roles: string[]; priority: number; tasks: number; pages: number; model: string };

const roleName = (key: string) => translateLabel(roles.find((r) => r.key === key)?.label ?? key);
const tasksText = (n?: number) => (n === undefined ? "" : n === 0 ? t("usual number of tasks") : n === 1 ? t("1 task") : t("{count} tasks", { count: n }));
const pagesText = (n?: number) => (n ? t("{count} pages at a time", { count: n }) : "");

function gpuOf(w: Worker): string {
  const devices = (w.info as { devices?: unknown } | undefined)?.devices;
  return Array.isArray(devices) ? devices.join(", ") : "";
}

/**
 * serverHelp says why this server does or doesn't do a job. It downloads
 * what no download worker takes and, unless MANGARR_PROCESSING=workers sends
 * all processing to the workers, processes what no encode worker takes. It
 * upscales only with the built-in upscaler, which the full image has.
 */
function serverHelp(role: string, remote: boolean, serverOnly: boolean, upscaler: boolean): string {
  if (role === "download") return t("Downloads the chapters no download worker takes");
  if (role === "encode") return remote ? t("Pages are processed on the workers (MANGARR_PROCESSING=workers)") : t("Processes the pages no encode worker takes");
  if (remote) return t("The worker that processes a chapter upscales it");
  if (serverOnly) return t("Started with MANGARR_MODE=server, so it never upscales itself");
  return upscaler ? t("Runs the upscaler on pages") : t("Needs the full image, which has the upscaling tools");
}

/** MachineForm changes what a machine does and how much of it at once. */
function MachineForm({ machine: m, phone, roles: jobs, routed, note, onSave, onSwitch, onRemove, onClose }: {
  machine: Machine;
  phone: boolean;
  roles: { key: string; label: string; help: string; fixed?: boolean }[];
  routed: Routed[];
  note?: string;
  onSave: (d: Draft) => Promise<void>;
  onSwitch: (on: boolean) => void;
  onRemove?: () => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<Draft>({ roles: m.roles, priority: m.priority ?? 0, tasks: m.tasks ?? 0, pages: m.pages ?? 0, model: m.model ?? "" });
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));
  const w = m.worker;
  const submit = async () => {
    setBusy(true);
    await onSave(draft);
    setBusy(false);
    onClose();
  };
  const known = !draft.model || m.models.some((x) => x.name === draft.model);
  const upscales = draft.roles.includes("upscale");
  return (
    <form className="flex flex-col gap-4 py-1" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <p className="min-w-0 flex-1 text-sm text-muted">
          {!phone && <b className="mr-2 font-semibold text-fg">{m.name}</b>}
          {w ? [t("{count} tasks since it was added", { count: w.tasksDone.toLocaleString() }), w.recent.seconds > 0 && t("{speed} MB/s while busy", { speed: (w.recent.bytesIn / w.recent.seconds / (1 << 20)).toFixed(1) }), `${w.prefix}…`].filter(Boolean).join(", ") : note}
        </p>
        {onRemove && !phone && <Button type="button" variant="ghost" size="sm" className="text-err!" icon={<Trash2 className="size-4" />} onClick={onRemove}>{t("Remove worker")}</Button>}
      </div>
      {phone && <Switch checked={m.enabled} onChange={onSwitch} label={t("Use {name}", { name: m.name })} />}
      {(m.priority !== undefined || m.tasks !== undefined || m.pages !== undefined) && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {(m.model !== undefined || (upscales && w)) && (
            <Field label={t("Upscale model")}>
              <Select value={draft.model} disabled={!upscales} onChange={(e) => set({ model: e.target.value })}>
                <option value="">{t("Profile's model")}</option>
                {m.models.map((x) => <option key={x.name} value={x.name} title={x.description}>{x.name}</option>)}
                {!known && <option value={draft.model}>{draft.model}</option>}
              </Select>
            </Field>
          )}
          {m.priority !== undefined && <Field label={t("Priority, lower goes first")}><Input type="number" value={draft.priority} onChange={(e) => set({ priority: Number(e.target.value) })} /></Field>}
          {m.tasks !== undefined && <Field label={t("Tasks at once")} help={w ? t("0 = default") : t("0 = no limit of its own")}><Input type="number" min={0} value={draft.tasks} onChange={(e) => set({ tasks: Number(e.target.value) })} /></Field>}
          {m.pages !== undefined && <Field label={t("Pages at a time")} help={w ? t("0 = the worker's own setting") : undefined}><Input type="number" min={w ? 0 : 1} max={64} value={draft.pages} onChange={(e) => set({ pages: Number(e.target.value) })} /></Field>}
        </div>
      )}
      <RoutedLink routed={routed} />
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        {jobs.map((r) => (
          <label key={r.key} title={translateLabel(r.help)} className={clsx("flex items-center gap-2 text-sm", phone && "min-h-11 text-base", r.fixed && "text-muted")}>
            <input type="checkbox" className={phone ? "size-6" : "size-4"} disabled={r.fixed} checked={draft.roles.includes(r.key)} onChange={(e) => set({ roles: e.target.checked ? [...draft.roles, r.key] : draft.roles.filter((x) => x !== r.key) })} />
            {translateLabel(r.label)}
          </label>
        ))}
        <span className={clsx("flex gap-2", phone ? "w-full" : "ml-auto")}>
          <Button type="button" className={phone ? "h-12! flex-1" : undefined} onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" loading={busy} disabled={!!w && draft.roles.length === 0} className={phone ? "h-12! flex-1" : undefined}>{t("Save")}</Button>
        </span>
      </div>
      {onRemove && phone && <Button type="button" variant="ghost" className="h-12! text-err!" icon={<Trash2 className="size-5" />} onClick={() => { onClose(); onRemove(); }}>{t("Remove worker")}</Button>}
    </form>
  );
}

type Routed = { r: S["UpscaleRoute"]; i: number };

/** RoutedLink says which upscale rules send pages to a row. */
function RoutedLink({ routed }: { routed: Routed[] }) {
  if (!routed.length) return null;
  return (
    <a href={`#${routeAnchor}`} className="mt-1 block text-xs text-accent-2 hover:underline">
      {t("Gets {what}", { what: routed.map(({ r, i }) => `${describeRoute(r)} (${t("rule {n}", { n: i + 1 })})`).join(", ") })}
    </a>
  );
}

type Busy = NonNullable<Worker["busy"]>[number];

/** shownBusy is how many tasks a row lists before it folds the rest. */
const shownBusy = 2;

/**
 * BusyList is what a worker is doing, one short line per task. A worker
 * with many tasks shows the first few and a count, unfolded on request.
 * Only downloads count pages as they go; the other tasks show their size.
 */
function BusyList({ busy }: { busy: Busy[] }) {
  const [open, setOpen] = useState(false);
  const shown = open ? busy : busy.slice(0, shownBusy);
  const kinds = Object.entries(busy.reduce<Record<string, number>>((n, b) => ({ ...n, [b.kind]: (n[b.kind] ?? 0) + 1 }), {}));
  return (
    <div className="flex w-56 flex-col gap-1">
      {busy.length > shownBusy && (
        <div className="text-xs text-fg">{t("{count} tasks", { count: busy.length })}: {kinds.map(([k, n]) => `${n} ${workerJob(k)}`).join(", ")}</div>
      )}
      {shown.map((b) => (
        <div key={b.taskId} className="flex items-center gap-2 text-xs" title={`${b.series || "?"}${b.chapter ? ` ${t("ch. {number}", { number: b.chapter })}` : ""} · ${bytes(b.bytesIn)}`}>
          <span className="w-16 shrink-0 text-muted">{workerJob(b.kind)}</span>
          <span className="min-w-0 flex-1 truncate text-fg">{b.series || "?"}{b.chapter && ` ${b.chapter}`}</span>
          {b.pagesDone > 0 && b.pagesTotal > 0 ? (
            <span className="flex shrink-0 items-center gap-1">
              <span className="h-1 w-10 rounded bg-border">
                <span className="block h-1 rounded bg-accent" style={{ width: `${(100 * b.pagesDone) / b.pagesTotal}%` }} />
              </span>
              {b.pagesDone}/{b.pagesTotal}
            </span>
          ) : (
            <span className="shrink-0">{b.pagesTotal ? t("{count} pages", { count: b.pagesTotal }) : ""}</span>
          )}
        </div>
      ))}
      {busy.length > shownBusy && (
        <button type="button" className="self-start text-xs text-accent hover:underline" onClick={() => setOpen(!open)}>
          {open ? t("Show less") : t("Show all {count}", { count: busy.length })}
        </button>
      )}
    </div>
  );
}

function AddWorker({ onClose, onCreated }: { onClose: () => void; onCreated: (name: string, key: string) => void }) {
  const toast = useToast();
  const [name, setName] = useState("");
  const [picked, setPicked] = useState<string[]>(["upscale"]);
  const [busy, setBusy] = useState(false);
  const create = async () => {
    setBusy(true);
    try {
      const r = await unwrap(api.POST("/api/v1/workers", { body: { name, roles: picked } }));
      onCreated(r.worker.name, r.key);
    } catch (e) {
      toast.fromError(e, t("Could not add the worker"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      onClose={onClose}
      title={t("Add worker")}
      footer={
        <>
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button variant="primary" disabled={!name.trim() || !picked.length || busy} onClick={create}>{t("Create key")}</Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <label className="text-sm font-medium">{t("Name")}</label>
          <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="gpu-box" />
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-sm font-medium">{t("What it may do")}</span>
          {roles.map((r) => (
            <label key={r.key} className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-1"
                checked={picked.includes(r.key)}
                onChange={(e) => setPicked(e.target.checked ? [...picked, r.key] : picked.filter((x) => x !== r.key))}
              />
              <span>
                {translateLabel(r.label)}
                <span className="block text-xs text-muted">{translateLabel(r.help)}</span>
              </span>
            </label>
          ))}
        </div>
      </div>
    </Modal>
  );
}

function IssuedKey({ name, value, onClose }: { name: string; value: string; onClose: () => void }) {
  const toast = useToast();
  return (
    <Modal open onClose={onClose} title={t("Key for {name}", { name })} footer={<Button variant="primary" onClick={onClose}>{t("Done")}</Button>}>
      <div className="flex flex-col gap-3">
        <p className="text-sm text-muted">{t("Copy it now: only its hash is kept here, so this is the one time it can be read.")}</p>
        <div className="flex items-center gap-2">
          <code className="flex-1 rounded border border-border bg-bg px-2 py-1 font-mono text-xs break-all">{value}</code>
          <IconButton
            title={t("Copy")}
            onClick={async () => {
              await navigator.clipboard.writeText(value);
              toast.success(t("Key copied"));
            }}
          >
            <Copy className="size-4" />
          </IconButton>
        </div>
        <p className="text-xs text-muted">{t("Give it to the worker as") + " "}<code>MANGARR_WORKER_KEY</code>{t(", with") + " "}<code>MANGARR_SERVER_URL</code>{" " + t("pointing at this server.")}</p>
      </div>
    </Modal>
  );
}
