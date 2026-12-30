import { t as tr, t } from "../../lib/i18n/core";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Plug, Plus, Star, Trash2 } from "lucide-react";
import { api, unwrap, type S } from "../../api/client";
import { Badge, Button, Confirm, EnvLock, Field, Input, Modal, SecretInput } from "../../components/ui";
import { DataList } from "../../components/list/DataList";
import { useListView, useLocalList, type Column } from "../../lib/listView";
import { useToast } from "../../lib/toast";

export type StorageRow = S["StorageResource"];
type StorageInput = S["Input"];

export const useStorages = () => useQuery({ queryKey: ["storages"], queryFn: () => unwrap(api.GET("/api/v1/storages")) });

/** storageName is how a storage reads in lists. */
export function storageName(s: StorageRow): string {
  return s.name;
}

/** storageWhere is where a storage keeps its files, in one line. */
export function storageWhere(s: StorageRow): string {
  if (s.kind === "local") return s.root;
  const bucket = s.prefix ? `${s.bucket} / ${s.prefix}` : s.bucket;
  return `${bucket} · ${s.endpoint ? s.endpoint.replace(/^https?:\/\//, "") : `AWS ${s.region}`}`;
}

/** storagePrefix is how a path inside a storage starts, for the path fields. */
export function storagePrefix(s: StorageRow | undefined): string {
  if (!s) return "";
  if (s.kind === "local") return s.root.endsWith("/") ? s.root : `${s.root}/`;
  return `${s.bucket}:/`;
}

export const useStorageSettings = () => useQuery({ queryKey: ["storages", "settings"], queryFn: () => unwrap(api.GET("/api/v1/storages/settings")) });

const kindLabel = (s: StorageRow) => (s.kind === "local" ? tr("Disk") : "S3");

const status = (s: StorageRow) => (s.ok ? t("Works") : s.kind === "local" ? t("Can't write") : t("Not working"));

/** Storages lists where root folders are kept: folders on this server and S3 buckets, one of them the primary. */
export function Storages({ onEdit }: { onEdit: (s: StorageRow | null) => void }) {
  const { data, isLoading, error } = useStorages();
  const { data: settings } = useStorageSettings();
  const qc = useQueryClient();
  const toast = useToast();
  const [testing, setTesting] = useState<number | null>(null);
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["storages"] });
    qc.invalidateQueries({ queryKey: ["rootfolders"] });
  };
  const test = async (s: StorageRow) => {
    setTesting(s.id);
    try {
      const r = await unwrap(api.POST("/api/v1/storages/{id}/test", { params: { path: { id: s.id } } }));
      if (r.ok) toast.success(tr("{name}: works", { name: s.name }));
      else toast.error(tr("{name}: {error}", { name: s.name, error: r.error ?? "" }));
      refresh();
    } catch (e) {
      toast.fromError(e);
    } finally {
      setTesting(null);
    }
  };
  const makePrimary = async (s: StorageRow) => {
    try {
      await unwrap(api.POST("/api/v1/storages/{id}/primary", { params: { path: { id: s.id } } }));
      refresh();
    } catch (e) {
      toast.fromError(e);
    }
  };
  const [removing, setRemoving] = useState<StorageRow | null>(null);
  const remove = async () => {
    if (!removing) return;
    try {
      await unwrap(api.DELETE("/api/v1/storages/{id}", { params: { path: { id: removing.id } } }));
      refresh();
    } catch (e) {
      toast.fromError(e);
    }
    setRemoving(null);
  };
  const locked = !!settings?.locked;
  const columns: Column<StorageRow>[] = [
    {
      id: "name", label: t("Name"), text: (s) => s.name, sort: (s) => s.name,
      cell: (s) => <span className="inline-flex flex-wrap items-center gap-2">{s.name}{s.primary && <Badge tone="accent">{t("Primary")}</Badge>}{s.managedBy === "file" && <EnvLock env="storage.json" />}</span>,
    },
    { id: "kind", label: t("Kind"), text: kindLabel, sort: kindLabel, cell: (s) => <Badge>{kindLabel(s)}</Badge> },
    { id: "where", label: t("Where"), text: storageWhere, sort: storageWhere, className: "font-mono text-xs" },
    { id: "libraries", label: t("Libraries"), text: (s) => String(s.rootFolders), sort: (s) => s.rootFolders, desc: true, right: true },
    { id: "status", label: t("Status"), text: status, sort: (s) => Number(s.ok), tone: (s) => (s.ok ? undefined : "text-err"), cell: (s) => <Badge tone={s.ok ? "ok" : "err"} title={s.error}>{status(s)}</Badge> },
    { id: "bucket", label: t("Bucket"), text: (s) => s.bucket, sort: (s) => s.bucket },
    { id: "region", label: t("Region"), text: (s) => s.region, sort: (s) => s.region },
    { id: "prefix", label: t("Folder in the bucket"), text: (s) => s.prefix, sort: (s) => s.prefix },
    { id: "public", label: t("Public address"), text: (s) => s.publicEndpoint, sort: (s) => s.publicEndpoint },
    { id: "managed", label: t("Managed by"), text: (s) => (s.managedBy === "file" ? "storage.json" : ""), sort: (s) => s.managedBy },
    { id: "error", label: t("Last error"), text: (s) => s.error ?? "", className: "text-xs text-err" },
  ];
  const view = useListView<StorageRow>({ id: "storages", param: "", columns, shown: ["kind", "where", "libraries", "status"], phoneShown: ["where", "status"] });
  const source = useLocalList(view, { rows: data, rowKey: (s) => String(s.id), loading: isLoading, error });
  return (
    <div className="mb-6">
      {locked && (
        <p className="mb-3 rounded-md border border-border bg-panel p-3 text-sm text-muted">
          {t("Storages and where each library is kept are set by {file} and MANGARR_STORAGE_LOCKED. Change them there; they are applied when mangarr starts.", { file: settings?.file ?? "storage.json" })}
        </p>
      )}
      <DataList
        view={view}
        source={source}
        search={false}
        fill={false}
        className="mb-2"
        rowKey={(s) => String(s.id)}
        label={t("Storages")}
        section={{ title: t("Storages"), note: t("Where libraries are kept. New libraries go on the primary unless you pick another.") }}
        count={(n) => t("{count} storages", { count: n })}
        pageActions={locked ? [] : [{ label: t("Add storage"), icon: <Plus />, main: true, run: () => onEdit(null) }]}
        actions={(s) => [
          ...(s.locked ? [] : [{ label: t("Edit"), icon: <Pencil />, main: true, run: () => onEdit(s) }]),
          { label: t("Test"), icon: <Plug />, disabled: testing === s.id, run: () => test(s) },
          ...(s.locked || s.primary ? [] : [{ label: t("Make primary"), icon: <Star />, run: () => makePrimary(s) }]),
          ...(s.locked ? [] : [{ label: s.primary ? t("Make another storage the primary first") : s.rootFolders > 0 ? t("Libraries are kept on it; move them first") : t("Remove"), icon: <Trash2 />, danger: true, disabled: s.primary || s.rootFolders > 0, run: () => setRemoving(s) }]),
        ]}
        empty={null}
      />
      <Confirm
        open={!!removing}
        title={t("Remove storage?")}
        danger
        confirmLabel={t("Remove")}
        message={t("mangarr forgets {name} and how to reach it. The folder or bucket itself is left alone.", { name: removing?.name ?? "" })}
        onConfirm={remove}
        onClose={() => setRemoving(null)}
      />
      <p className="text-xs text-muted">
        {t("Bucket keys are stored encrypted and never shown again. Workers don't need these: they upload through short-lived links from this server.")}
      </p>
    </div>
  );
}

const blank: StorageInput = { name: "", kind: "local", root: "", endpoint: "", publicEndpoint: "", region: "", bucket: "", prefix: "", accessKey: "", secretKey: "", pathStyle: true };

/** StorageDialog adds a storage (a folder on this server or an S3 bucket), or edits one (a bucket's secret key stays unless a new one is typed). */
export function StorageDialog({ storage, onClose, onSaved }: { storage: StorageRow | null; onClose: () => void; onSaved: (s: StorageRow) => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [v, setV] = useState<StorageInput>(() =>
    storage
      ? { name: storage.name, kind: storage.kind as StorageInput["kind"], root: storage.kind === "local" ? storage.root : "", endpoint: storage.endpoint, publicEndpoint: storage.publicEndpoint, region: storage.region, bucket: storage.bucket, prefix: storage.prefix, accessKey: storage.accessKey, secretKey: "", pathStyle: storage.pathStyle }
      : blank,
  );
  const [primary, setPrimary] = useState(false);
  const local = v.kind === "local";
  const [result, setResult] = useState<S["StorageTest"] | null>(null);
  const [busy, setBusy] = useState(false);
  const patch = (p: Partial<StorageInput>) => {
    setV({ ...v, ...p });
    setResult(null);
  };
  const test = async () => {
    setBusy(true);
    try {
      setResult(await unwrap(api.POST("/api/v1/storages/test", { params: { query: { id: storage?.id ?? 0 } }, body: v })));
    } catch (e) {
      toast.fromError(e);
    } finally {
      setBusy(false);
    }
  };
  const save = async () => {
    setBusy(true);
    try {
      const saved = storage
        ? await unwrap(api.PUT("/api/v1/storages/{id}", { params: { path: { id: storage.id } }, body: v }))
        : await unwrap(api.POST("/api/v1/storages", { body: v }));
      if (primary && !saved.primary) await unwrap(api.POST("/api/v1/storages/{id}/primary", { params: { path: { id: saved.id } } }));
      qc.invalidateQueries({ queryKey: ["storages"] });
      qc.invalidateQueries({ queryKey: ["rootfolders"] });
      onSaved(saved);
    } catch (e) {
      toast.fromError(e);
    } finally {
      setBusy(false);
    }
  };
  const ready = !!v.name && (local ? !!v.root : !!v.bucket && !!v.accessKey && (!!storage || !!v.secretKey));
  return (
    <Modal
      open
      onClose={onClose}
      title={storage ? t("Edit {name}", { name: storage.name }) : t("Add a storage")}
      footer={
        <>
          <Button disabled={!ready || busy} onClick={() => void test()}>
            {t("Test")}
          </Button>
          <span className="grow" />
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button variant="primary" disabled={!ready || busy} onClick={() => void save()}>
            {t("Save")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {!storage && (
          <div role="group" aria-label={tr("Kind")} className="flex overflow-hidden rounded-lg border border-border">
            {(["local", "s3"] as const).map((k) => (
              <button
                key={k}
                type="button"
                aria-pressed={v.kind === k}
                className={`h-11 flex-1 text-sm font-medium ${v.kind === k ? "bg-panel-2 text-fg border-b-2 border-accent" : "text-muted"}`}
                onClick={() => patch({ kind: k })}
              >
                {k === "local" ? t("A folder on this server") : t("S3-compatible bucket")}
              </button>
            ))}
          </div>
        )}
        <Field label={t("Name")}>
          <Input aria-label={tr("Name")} value={v.name} onChange={(e) => patch({ name: e.target.value })} placeholder={local ? "hdd" : tr("Home bucket")} />
        </Field>
        {local ? (
          <Field label={t("Folder")} help={t("An absolute path the server can write, e.g. a disk mounted into the container.")}>
            <Input aria-label={tr("Folder")} className="font-mono" value={v.root ?? ""} onChange={(e) => patch({ root: e.target.value })} placeholder={"/mnt/hdd"} />
          </Field>
        ) : (
          <>
        <Field label={t("Endpoint")} help={t("Empty for AWS.")}>
          <Input aria-label={tr("Endpoint")} value={v.endpoint} onChange={(e) => patch({ endpoint: e.target.value })} placeholder="https://s3.example.com" />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("Bucket")}>
            <Input aria-label={tr("Bucket")} value={v.bucket} onChange={(e) => patch({ bucket: e.target.value })} />
          </Field>
          <Field label={t("Region")}>
            <Input aria-label={tr("Region")} value={v.region} onChange={(e) => patch({ region: e.target.value })} placeholder="us-east-1" />
          </Field>
        </div>
        <Field label={t("Prefix")} help={t("Optional, to share a bucket with other things.")}>
          <Input aria-label={tr("Prefix")} value={v.prefix} onChange={(e) => patch({ prefix: e.target.value })} />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("Access key")}>
            <Input aria-label={tr("Access key")} value={v.accessKey} autoComplete="off" spellCheck={false} onChange={(e) => patch({ accessKey: e.target.value })} />
          </Field>
          <Field label={t("Secret key")}>
            <SecretInput aria-label={tr("Secret key")} value={v.secretKey ?? ""} onChange={(s) => patch({ secretKey: s })} placeholder={storage ? tr("Saved. Type to replace it.") : undefined} />
          </Field>
        </div>
        <Field label={t("Address for reading apps")} help={t("Where phones and e-readers reach the bucket for direct chapter downloads, when that differs from the endpoint.")}>
          <Input aria-label={tr("Address for reading apps")} value={v.publicEndpoint} onChange={(e) => patch({ publicEndpoint: e.target.value })} placeholder={tr("Same as the endpoint")} />
        </Field>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="accent-accent" checked={v.pathStyle} onChange={(e) => patch({ pathStyle: e.target.checked })} />
          {t("Path-style addresses (most self-hosted services)")}
        </label>
          </>
        )}
        {!storage?.primary && (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="accent-accent" checked={primary} onChange={(e) => setPrimary(e.target.checked)} />
            {t("Make it the primary storage")}
          </label>
        )}
        {result &&
          (result.ok ? (
            <p className="text-sm text-ok">{local ? t("Works: the folder exists and a test file was written and removed.") : t("Connected: listed, wrote and removed a test file.")}</p>
          ) : (
            <p className="text-sm text-err">{result.error}</p>
          ))}
      </div>
    </Modal>
  );
}
