import { t as tr, t } from "../../lib/i18n/core";
import { backupType } from "../../lib/names";
import { useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArchiveRestore, Download, FileUp, Plus, ShieldCheck, Trash2, Upload } from "lucide-react";
import { api, apiUrl, unwrap, type S } from "../../api/client";
import { DataList } from "../../components/list/DataList";
import { Badge, Confirm, EmptyState, Progress } from "../../components/ui";
import { useDocumentTitle } from "../../lib/documentTitle";
import { useListView, useLocalList, type Column } from "../../lib/listView";
import { bytes, dateTime, relative } from "../../lib/format";
import { uploadFile } from "../../lib/uploadFile";
import { useToast } from "../../lib/toast";

type Backup = S["BackupBackup"];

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
  const { data, isLoading, error } = useQuery({ queryKey: ["backups"], queryFn: () => unwrap(api.GET("/api/v1/system/backups")) });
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
  const saveLibrary = async () => {
    setCreating(true);
    try {
      await unwrap(api.POST("/api/v1/system/backups/library"));
      qc.invalidateQueries({ queryKey: ["backups"] });
      toast.success(tr("Library file saved"), tr("Download it and import it on another server"));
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
      await uploadFile("/api/v1/system/backups/upload", f, (done, total) => setSent({ done, total }));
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
  useDocumentTitle(t("Backups"));
  const checked = (b: Backup) => b.verification;
  // a library file is for importing on another server, not for restoring
  const library = (b: Backup) => b.type === "library";
  const status = (b: Backup) => (library(b) ? t("For import") : verifying === b.name ? t("Checking…") : checked(b) ? t("Restorable") : t("Not verified"));
  const columns: Column<Backup>[] = [
    { id: "name", label: t("Name"), text: (b) => b.name, cell: (b) => <span className="break-all">{b.name}</span>, sort: (b) => b.name },
    { id: "type", label: t("Type"), text: (b) => (library(b) ? t("Library file") : backupType(b.type)), sort: (b) => backupType(b.type), className: "whitespace-nowrap" },
    { id: "size", label: t("Size"), text: (b) => bytes(b.size), sort: (b) => b.size, desc: true, right: true, className: "whitespace-nowrap" },
    { id: "created", label: t("Created"), text: (b) => relative(b.created), cell: (b) => <span title={dateTime(b.created)}>{relative(b.created)}</span>, sort: (b) => Date.parse(b.created), desc: true, className: "whitespace-nowrap" },
    {
      id: "status", label: t("Status"), badge: true, sort: (b) => (checked(b) ? 1 : 0), desc: true, className: "whitespace-nowrap",
      text: status,
      cell: (b) => (
        <>
          <Badge tone={library(b) ? "info" : checked(b) ? "ok" : "warn"}>{status(b)}</Badge>
          {b.verification && !view.phone && <span className="block text-xs text-muted" title={dateTime(b.verification.verifiedAt)}>{t("checked {when}", { when: relative(b.verification.verifiedAt) })}</span>}
        </>
      ),
    },
    { id: "checked", label: t("Checked on"), text: (b) => (b.verification ? dateTime(b.verification.verifiedAt) : ""), sort: (b) => b.verification?.verifiedAt, desc: true, className: "whitespace-nowrap" },
    { id: "version", label: t("Made by version"), text: (b) => b.verification?.sourceVersion ?? "", sort: (b) => b.verification?.sourceVersion },
    { id: "database", label: t("Database"), text: (b) => b.verification?.sourceDatabase ?? "", sort: (b) => b.verification?.sourceDatabase },
    { id: "rows", label: t("Rows"), text: (b) => b.verification?.total.toLocaleString() ?? "", sort: (b) => b.verification?.total, desc: true, right: true },
    { id: "checksum", label: t("Checksum"), text: (b) => b.verification?.checksum ?? "", className: "break-all font-mono text-xs" },
  ];
  const view = useListView({ id: "backups", param: "", columns, shown: ["type", "size", "created", "status"], phoneShown: ["created", "size", "status"], usual: "-created" });
  const source = useLocalList(view, { rows: data ?? undefined, rowKey: (b) => b.name, loading: isLoading, error });
  return (
    <>
      <input ref={file} type="file" accept=".zip,application/zip" hidden onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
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
      <DataList
        view={view}
        source={source}
        search={false}
        rowKey={(b) => b.name}
        label={t("Backups")}
        intro={t("A backup restores a whole server. A library file adds its titles, tags and reading progress to another one, without passwords, settings or chapter files.")}
        count={(n) => t("{count} backups", { count: n })}
        actions={(b) => [
          { label: t("Download"), icon: <Download />, main: true, href: apiUrl(`api/v1/system/backups/${encodeURIComponent(b.name)}`) },
          ...(library(b) ? [] : [
          { label: t("Verify"), icon: <ShieldCheck />, disabled: verifying === b.name, run: () => verify(b.name) },
          { label: t("Restore"), icon: <ArchiveRestore />, run: () => setRestoring(b.name) },
          ]),
          { label: t("Delete"), icon: <Trash2 />, danger: true, run: () => setDeleting(b.name) },
        ]}
        pageActions={[
          { label: t("Add a backup file"), icon: <Upload />, main: true, disabled: uploading, run: () => file.current?.click() },
          { label: t("Save library file"), icon: <FileUp />, main: true, disabled: creating, run: saveLibrary },
          { label: t("Back up now"), icon: <Plus />, main: true, primary: true, disabled: creating, run: create },
        ]}
        empty={<EmptyState title={t("No backups yet")} />}
      />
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
