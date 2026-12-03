import { t as tr, t } from "../../lib/i18n/core";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Plug, Plus, Trash2 } from "lucide-react";
import { api, unwrap, type S } from "../../api/client";
import { Badge, Button, Card, EnvLock, Field, IconButton, Input, Loading, Modal, SecretInput, Table, Td, Th } from "../../components/ui";
import { useToast } from "../../lib/toast";

export type StorageRow = S["StorageResource"];
type StorageInput = S["Input"];

export const useStorages = () => useQuery({ queryKey: ["storages"], queryFn: () => unwrap(api.GET("/api/v1/storages")) });

/** storageName is how a storage reads in lists: its kind and name. */
export function storageName(s: StorageRow): string {
  return s.kind === "s3" ? `S3 · ${s.name}` : s.name;
}

/** S3Storages lists the saved S3 storages root folders can be kept on. */
export function S3Storages({ onEdit }: { onEdit: (s: StorageRow | null) => void }) {
  const { data, isLoading } = useStorages();
  const qc = useQueryClient();
  const toast = useToast();
  const [testing, setTesting] = useState<number | null>(null);
  const test = async (s: StorageRow) => {
    setTesting(s.id);
    try {
      const r = await unwrap(api.POST("/api/v1/storages/{id}/test", { params: { path: { id: s.id } } }));
      if (r.ok) toast.success(tr("{name}: connected", { name: storageName(s) }));
      else toast.error(tr("{name}: {error}", { name: storageName(s), error: r.error ?? "" }));
      qc.invalidateQueries({ queryKey: ["storages"] });
    } catch (e) {
      toast.fromError(e);
    } finally {
      setTesting(null);
    }
  };
  const remove = async (s: StorageRow) => {
    try {
      await unwrap(api.DELETE("/api/v1/storages/{id}", { params: { path: { id: s.id } } }));
      qc.invalidateQueries({ queryKey: ["storages"] });
    } catch (e) {
      toast.fromError(e);
    }
  };
  const rows = data ?? [];
  return (
    <Card
      title={t("S3 storage")}
      className="mb-6"
      actions={
        <Button size="sm" icon={<Plus className="size-4" />} onClick={() => onEdit(null)}>
          {t("Add an S3 storage")}
        </Button>
      }
    >
      {isLoading && <Loading />}
      {rows.length > 0 && (
        <Table className="mb-3">
          <thead>
            <tr>
              <Th>{t("Name")}</Th>
              <Th>{t("Bucket")}</Th>
              <Th>{t("Endpoint")}</Th>
              <Th>{t("Root folders")}</Th>
              <Th>{t("Status")}</Th>
              <Th />
            </tr>
          </thead>
          <tbody>
            {rows.map((s) => (
              <tr key={s.id}>
                <Td className="font-medium">
                  <span className="flex flex-wrap items-center gap-2">
                    {storageName(s)} {s.primary && <Badge tone="info">{t("Primary")}</Badge>} {s.locked && <EnvLock env={s.managedBy === "file" ? "storage.json" : "MANGARR_STORAGE_LOCKED"} />}
                  </span>
                </Td>
                <Td className="font-mono text-xs">{s.kind === "local" ? s.root : s.prefix ? `${s.bucket} / ${s.prefix}` : s.bucket}</Td>
                <Td className="font-mono text-xs">{s.kind === "local" ? "" : s.endpoint || `AWS · ${s.region}`}</Td>
                <Td>{s.rootFolders}</Td>
                <Td>
                  {s.ok ? (
                    <Badge tone="ok">{t("Connected")}</Badge>
                  ) : (
                    <Badge tone="err" title={s.error}>
                      {t("Not working")}
                    </Badge>
                  )}
                </Td>
                <Td className="whitespace-nowrap text-right">
                  <IconButton title={tr("Test")} disabled={testing === s.id} onClick={() => void test(s)}>
                    <Plug className="size-4" />
                  </IconButton>
                  {!s.locked && s.kind === "s3" && (
                    <>
                      <IconButton title={tr("Edit")} onClick={() => onEdit(s)}>
                        <Pencil className="size-4" />
                      </IconButton>
                      <IconButton
                        title={s.rootFolders > 0 ? tr("Root folders are kept on it; move them first") : tr("Remove")}
                        disabled={s.rootFolders > 0}
                        onClick={() => void remove(s)}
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
      <p className="text-xs text-muted">
        {t("Secret keys are stored encrypted and never shown again. A storage that root folders use can't be removed; move those folders first. Workers don't need these: they upload through short-lived links from this server.")}
      </p>
    </Card>
  );
}

const blank: StorageInput = { name: "", endpoint: "", publicEndpoint: "", region: "", bucket: "", prefix: "", accessKey: "", secretKey: "", pathStyle: true };

/** StorageDialog adds an S3 storage, or edits one (whose secret key stays unless a new one is typed). */
export function StorageDialog({ storage, onClose, onSaved }: { storage: StorageRow | null; onClose: () => void; onSaved: (s: StorageRow) => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [v, setV] = useState<StorageInput>(() =>
    storage
      ? { name: storage.name, endpoint: storage.endpoint, publicEndpoint: storage.publicEndpoint, region: storage.region, bucket: storage.bucket, prefix: storage.prefix, accessKey: storage.accessKey, secretKey: "", pathStyle: storage.pathStyle }
      : blank,
  );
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
      qc.invalidateQueries({ queryKey: ["storages"] });
      qc.invalidateQueries({ queryKey: ["rootfolders"] });
      onSaved(saved);
    } catch (e) {
      toast.fromError(e);
    } finally {
      setBusy(false);
    }
  };
  const ready = !!v.name && !!v.bucket && !!v.accessKey && (!!storage || !!v.secretKey);
  return (
    <Modal
      open
      onClose={onClose}
      title={storage ? t("Edit {name}", { name: storage.name }) : t("Add an S3 storage")}
      footer={
        <>
          <Button disabled={!ready || busy} onClick={() => void test()}>
            {t("Test connection")}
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
        <Field label={t("Name")}>
          <Input aria-label={tr("Name")} value={v.name} onChange={(e) => patch({ name: e.target.value })} placeholder={tr("Home bucket")} />
        </Field>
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
        {result && (result.ok ? <p className="text-sm text-ok">{t("Connected: listed, wrote and removed a test file.")}</p> : <p className="text-sm text-err">{result.error}</p>)}
      </div>
    </Modal>
  );
}
