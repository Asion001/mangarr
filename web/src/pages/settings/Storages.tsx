import { t as tr, t } from "../../lib/i18n/core";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Plug, Plus, Trash2 } from "lucide-react";
import { api, unwrap, type S } from "../../api/client";
import { Badge, Button, Card, Confirm, EnvLock, Field, IconButton, Input, Loading, Modal, SecretInput, Table, Td, Th } from "../../components/ui";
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

/** Storages lists where root folders are kept: folders on this server and S3 buckets, one of them the primary. */
export function Storages({ onEdit }: { onEdit: (s: StorageRow | null) => void }) {
  const { data, isLoading } = useStorages();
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
  const rows = data ?? [];
  const locked = !!settings?.locked;
  return (
    <Card
      title={
        <span className="flex flex-col gap-0.5">
          <span className="flex items-center gap-2">
            {t("Storages")} {locked && <Badge>{t("Locked")}</Badge>}
          </span>
          <span className="text-xs font-normal text-muted">{t("Where libraries are kept. New libraries go on the primary unless you pick another.")}</span>
        </span>
      }
      className="mb-6"
      actions={
        !locked && (
          <Button size="sm" icon={<Plus className="size-4" />} onClick={() => onEdit(null)}>
            {t("Add storage")}
          </Button>
        )
      }
    >
      {locked && (
        <p className="mb-3 rounded-md border border-border bg-bg p-3 text-sm text-muted">
          {t("Storages and where each library is kept are set by {file} and MANGARR_STORAGE_LOCKED. Change them there; they are applied when mangarr starts.", { file: settings?.file ?? "storage.json" })}
        </p>
      )}
      {isLoading && <Loading />}
      {rows.length > 0 && (
        <Table className="mb-3">
          <thead>
            <tr>
              <Th>{t("Name")}</Th>
              <Th>{t("Kind")}</Th>
              <Th>{t("Where")}</Th>
              <Th>{t("Libraries")}</Th>
              <Th>{t("Status")}</Th>
              <Th />
            </tr>
          </thead>
          <tbody>
            {rows.map((s) => (
              <tr key={s.id}>
                <Td className="font-medium">
                  <span className="inline-flex flex-wrap items-center gap-2">
                    {s.name}
                    {s.primary && <Badge tone="accent">{t("Primary")}</Badge>}
                    {s.managedBy === "file" && <EnvLock env="storage.json" />}
                  </span>
                </Td>
                <Td>
                  <Badge>{kindLabel(s)}</Badge>
                </Td>
                <Td className="font-mono text-xs">{storageWhere(s)}</Td>
                <Td>{s.rootFolders}</Td>
                <Td>
                  {s.ok ? (
                    <Badge tone="ok">{t("Works")}</Badge>
                  ) : (
                    <Badge tone="err" title={s.error}>
                      {s.kind === "local" ? t("Can't write") : t("Not working")}
                    </Badge>
                  )}
                </Td>
                <Td className="whitespace-nowrap text-right">
                  {!s.locked && !s.primary && (
                    <Button size="sm" variant="ghost" onClick={() => void makePrimary(s)}>
                      {t("Make primary")}
                    </Button>
                  )}
                  <IconButton title={tr("Test")} disabled={testing === s.id} onClick={() => void test(s)}>
                    <Plug className="size-4" />
                  </IconButton>
                  {!s.locked && (
                    <>
                      <IconButton title={tr("Edit")} onClick={() => onEdit(s)}>
                        <Pencil className="size-4" />
                      </IconButton>
                      <IconButton
                        title={s.primary ? tr("Make another storage the primary first") : s.rootFolders > 0 ? tr("Libraries are kept on it; move them first") : tr("Remove")}
                        disabled={s.primary || s.rootFolders > 0}
                        onClick={() => setRemoving(s)}
                      >
                        <Trash2 className="size-4" />
                      </IconButton>
                    </>
                  )}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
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
    </Card>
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
