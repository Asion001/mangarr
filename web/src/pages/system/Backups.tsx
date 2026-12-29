import { t as tr, t } from "../../lib/i18n/core";
import { backupType } from "../../lib/names";
import { useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArchiveRestore, Plus, ShieldCheck, Trash2, Upload } from "lucide-react";
import { api, apiUrl, basePath, unwrap } from "../../api/client";
import { Badge, Button, Confirm, EmptyState, IconButton, IconDownloadLink, Loading, PageHeader, Progress, Table, Td, Th } from "../../components/ui";
import { bytes, dateTime } from "../../lib/format";
import { useToast } from "../../lib/toast";

export function BackupsPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [sent, setSent] = useState<{ done: number; total: number } | null>(null);
  const [restoring, setRestoring] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [verifying, setVerifying] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const { data, isLoading } = useQuery({ queryKey: ["backups"], queryFn: () => unwrap(api.GET("/api/v1/system/backups")) });
  const create = async () => {
    setCreating(true);
    try {
      await unwrap(api.POST("/api/v1/system/backups"));
      qc.invalidateQueries({ queryKey: ["backups"] });
      toast.success(tr("Backup created"));
    } catch (e) {
      toast.fromError(e);
    } finally {
      setCreating(false);
    }
  };
  const upload = async (f: File) => {
    setUploading(true);
    setSent({ done: 0, total: f.size });
    try {
      await uploadFile(f, (done, total) => setSent({ done, total }));
      qc.invalidateQueries({ queryKey: ["backups"] });
      toast.success(tr("Backup added"), tr("Restore it from the list"));
    } catch (e) {
      toast.fromError(e, tr("Couldn't add the backup"));
    } finally {
      setUploading(false);
      setSent(null);
      if (file.current) file.current.value = "";
    }
  };
  const restore = async () => {
    if (!restoring) return;
    try {
      await unwrap(api.POST("/api/v1/system/backups/{name}/restore", { params: { path: { name: restoring } } }));
      navigate("/system/database");
    } catch (e) {
      toast.fromError(e, tr("Couldn't restore"));
    }
    setRestoring(null);
  };
  const verify = async (name: string) => {
    setVerifying(name);
    try {
      const v = await unwrap(api.POST("/api/v1/system/backups/{name}/verify", { params: { path: { name } } }));
      qc.invalidateQueries({ queryKey: ["backups"] });
      toast.success(tr("Backup verified"), tr("{rows} rows from mangarr {version} on {database}", { rows: v.total, version: v.sourceVersion || "?", database: v.sourceDatabase || "?" }));
    } catch (e) {
      toast.fromError(e, tr("This backup can't be restored"));
    } finally {
      setVerifying(null);
    }
  };
  const remove = async () => {
    if (!deleting) return;
    try {
      await unwrap(api.DELETE("/api/v1/system/backups/{name}", { params: { path: { name: deleting } } }));
      qc.invalidateQueries({ queryKey: ["backups"] });
    } catch (e) {
      toast.fromError(e);
    }
    setDeleting(null);
  };
  return (
    <>
      <PageHeader
        title={t("Backups")}
        subtitle={t("The whole database, on SQLite and PostgreSQL alike. A backup restores into either, also on another install.")}
        actions={
          <>
            <input ref={file} type="file" accept=".zip,application/zip" hidden onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
            <Button icon={<Upload className="size-4" />} loading={uploading} onClick={() => file.current?.click()}>{t("Add a backup file")}</Button>
            <Button variant="primary" loading={creating} icon={<Plus className="size-4" />} onClick={create}>{t("Back up now")}</Button>
          </>
        }
      />
      {sent && (
        <div className="mb-4 space-y-1.5">
          <div className="flex justify-between text-xs text-muted">
            <span>{sent.done < sent.total ? t("Uploading the backup…") : t("Checking the backup…")}</span>
            <span className="tabular-nums">
              {bytes(sent.done)} / {bytes(sent.total)}
            </span>
          </div>
          <Progress value={sent.total ? (100 * sent.done) / sent.total : 0} />
        </div>
      )}
      {isLoading && <Loading />}
      {data?.length === 0 && <EmptyState title={t("No backups yet")} />}
      {data && data.length > 0 && (
        <Table>
          <thead>
            <tr>
              <Th>{t("Name")}</Th>
              <Th>{t("Type")}</Th>
              <Th>{t("Size")}</Th>
              <Th>{t("Created")}</Th>
              <Th>{t("Verified")}</Th>
              <Th />
            </tr>
          </thead>
          <tbody>
            {data.map((b) => (
              <tr key={b.name}>
                <Td className="font-mono text-xs">{b.name}</Td>
                <Td>
                  <Badge>{backupType(b.type)}</Badge>
                </Td>
                <Td>{bytes(b.size)}</Td>
                <Td className="text-muted">{dateTime(b.created)}</Td>
                <Td>
                  {b.verification ? (
                    <span
                      title={[
                        tr("Verified {when}", { when: dateTime(b.verification.verifiedAt) }),
                        `mangarr ${b.verification.sourceVersion || "?"} · ${b.verification.sourceDatabase || "?"}`,
                        tr("{rows} rows", { rows: b.verification.total }),
                        `SHA-256 ${b.verification.checksum}`,
                      ].join("\n")}
                    >
                      <Badge tone="ok">{t("Restorable")}</Badge>
                      <span className="ml-2 text-xs whitespace-nowrap text-muted">{dateTime(b.verification.verifiedAt)}</span>
                    </span>
                  ) : (
                    <Badge tone="warn">{t("Not verified")}</Badge>
                  )}
                </Td>
                <Td className="text-right">
                  <div className="flex justify-end">
                    <IconButton title={t("Verify")} disabled={verifying === b.name} onClick={() => verify(b.name)}>
                      <ShieldCheck className={verifying === b.name ? "size-4 animate-pulse" : "size-4"} />
                    </IconButton>
                    <IconDownloadLink title={t("Download")} href={apiUrl(`api/v1/system/backups/${encodeURIComponent(b.name)}`)} />
                    <IconButton title={t("Restore")} onClick={() => setRestoring(b.name)}>
                      <ArchiveRestore className="size-4" />
                    </IconButton>
                    <IconButton title={t("Delete")} onClick={() => setDeleting(b.name)}>
                      <Trash2 className="size-4" />
                    </IconButton>
                  </div>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      <Confirm
        open={!!restoring}
        title={t("Restore backup")}
        danger
        confirmLabel={t("Replace data and restart")}
        message={t("All of mangarr's data is replaced with the data of {name}, then mangarr restarts. Files in your library aren't touched. Make a backup first if you might want today's data back.", { name: restoring ?? "" })}
        onConfirm={restore}
        onClose={() => setRestoring(null)}
      />
      <Confirm
        open={!!deleting}
        title={t("Delete backup?")}
        danger
        confirmLabel={t("Delete")}
        message={t("{name} is removed from disk. This can't be undone.", { name: deleting ?? "" })}
        onConfirm={remove}
        onClose={() => setDeleting(null)}
      />
    </>
  );
}

// uploadFile sends a backup with XMLHttpRequest, which (unlike fetch)
// reports how much of the body has gone out.
function uploadFile(f: File, progress: (done: number, total: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", basePath + "/api/v1/system/backups/upload");
    xhr.setRequestHeader("Content-Type", "application/zip");
    xhr.upload.onprogress = (e) => progress(e.loaded, e.lengthComputable ? e.total : f.size);
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) return resolve();
      let detail = "";
      try {
        detail = JSON.parse(xhr.responseText).detail ?? "";
      } catch {
        // not JSON
      }
      reject(new Error(detail || `HTTP ${xhr.status}`));
    };
    xhr.onerror = () => reject(new Error(tr("The upload was interrupted")));
    xhr.send(f);
  });
}
