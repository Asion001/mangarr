import { label, t as tr, t } from "../../lib/i18n/core";
import { useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileUp, FolderOpen, Server, Trash2 } from "lucide-react";
import { api, unwrap, type S } from "../../api/client";
import { Badge, Button, ButtonLink, Card, Confirm, EmptyState, ErrorBox, Field, Input, PageHeader, SecretInput, Select, Spinner, TextButton } from "../../components/ui";
import { date, relative } from "../../lib/format";
import { DataList } from "../../components/list/DataList";
import { useListView, useLocalList, type Column } from "../../lib/listView";
import { useToast } from "../../lib/toast";

export type ImportResource = S["ImportResource"];

export const useImports = () => useQuery({ queryKey: ["imports"], queryFn: () => unwrap(api.GET("/api/v1/imports")) });

export const formatLabel = (imp: Pick<ImportResource, "format" | "info">) =>
  imp.format === "account"
    ? Object.values(imp.info.sources ?? {})[0] ?? tr("Site account")
    : imp.format === "requests"
      ? tr("Requests")
      : imp.format === "aidoku"
        ? "Aidoku"
        : imp.format === "mangarr"
          ? "Mangarr"
          : "Mihon / Tachiyomi";

export function statusTone(s: string) {
  return s === "done" ? "ok" : s === "failed" ? "err" : s === "review" ? "accent" : "info";
}

export function statusLabel(s: string) {
  return { mapping: t("being matched"), review: t("ready to import"), running: t("importing"), done: t("done"), failed: t("failed") }[s] ?? s;
}

/** ImportsPage uploads backups of other apps and lists earlier imports. */
export function ImportsPage() {
  const { data, isLoading, error } = useImports();
  const qc = useQueryClient();
  const toast = useToast();
  const nav = useNavigate();
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [del, setDel] = useState<ImportResource | null>(null);

  const upload = useMutation({
    mutationFn: (file: File) =>
      unwrap(
        api.POST("/api/v1/imports", {
          params: { query: { fileName: file.name } },
          body: file as unknown as string,
          bodySerializer: (b: unknown) => b as BodyInit,
          headers: { "Content-Type": "application/octet-stream" },
        }),
      ),
    onSuccess: (imp) => {
      qc.invalidateQueries({ queryKey: ["imports"] });
      nav(`/import/${imp.id}`);
    },
    onError: (e) => toast.fromError(e, tr("Couldn't read the backup")),
  });

  const pick = (files: FileList | null) => {
    const f = files?.[0];
    if (f) upload.mutate(f);
  };

  const lists = (i: ImportResource) => (i.format === "account" && i.info.categories.length ? t("Lists") + ": " + i.info.categories.length : "");
  const made = (i: ImportResource) => (i.format !== "account" && i.info.backupDate ? date(i.info.backupDate) : "");
  const columns: Column<ImportResource>[] = [
    {
      id: "import", label: t("Import"), text: (i) => i.fileName, sort: (i) => i.fileName,
      cell: (i) => (
        <>
          <Link to={`/import/${i.id}`} className="hover:text-accent-2">{i.fileName}</Link>
          {i.requestedByName && <span className="ml-2"><Badge tone="accent">{t("asked by {name}", { name: i.requestedByName })}</Badge></span>}
          <span className="block text-xs font-normal text-muted">{lists(i) || (made(i) && t("made") + " " + made(i))}</span>
        </>
      ),
    },
    { id: "from", label: t("From"), text: formatLabel, sort: formatLabel },
    {
      id: "status", label: t("Status"), text: (i) => statusLabel(i.status), sort: (i) => i.status, tone: (i) => (i.status === "failed" ? "text-err" : undefined),
      cell: (i) => <><Badge tone={statusTone(i.status)}>{statusLabel(i.status)}</Badge>{i.progress && <span className="mt-1 block text-xs text-muted">{i.progress}</span>}</>,
    },
    { id: "manga", label: t("Manga"), text: (i) => t("{done} of {count} imported", { done: i.counts.imported ?? 0, count: i.counts.all ?? 0 }), sort: (i) => i.counts.all ?? 0, desc: true, className: "whitespace-nowrap text-muted" },
    { id: "uploaded", label: t("Uploaded"), text: (i) => relative(i.createdAt), sort: (i) => i.createdAt, desc: true, className: "whitespace-nowrap text-muted" },
    { id: "by", label: t("Requested by"), text: (i) => i.requestedByName ?? "", sort: (i) => i.requestedByName },
    { id: "made", label: t("Backup made on"), text: made, sort: (i) => (made(i) ? i.info.backupDate : undefined), desc: true, className: "whitespace-nowrap" },
    { id: "categories", label: t("Categories"), text: (i) => String(i.info.categories.length || ""), sort: (i) => i.info.categories.length, desc: true, right: true },
    { id: "progress", label: t("Progress"), text: (i) => i.progress ?? "" },
  ];
  const view = useListView<ImportResource>({ id: "imports", param: "", columns, shown: ["from", "status", "manga", "uploaded"], phoneShown: ["status", "manga", "uploaded"], usual: "-uploaded" });
  const source = useLocalList(view, { rows: data, rowKey: (i) => String(i.id), loading: isLoading, error });

  return (
    <>
      <PageHeader title={t("Import library")} subtitle={t("Restore your library, read chapters and lists from another app's backup or a manga site account")} actions={<ButtonLink to="/import/mangarr" icon={<Server className="size-4" />}>{t("From another Mangarr server")}</ButtonLink>} />
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Card title={t("From an app backup")}>
          <div
            onDragOver={(e) => (e.preventDefault(), setDragging(true))}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => (e.preventDefault(), setDragging(false), pick(e.dataTransfer.files))}
            className={`flex flex-col items-center gap-3 rounded-lg border-2 border-dashed p-8 text-center transition ${dragging ? "border-accent bg-accent/5" : "border-border"}`}
          >
            {upload.isPending ? <Spinner className="size-8" /> : <FileUp className="size-8 text-muted" />}
            <div className="text-sm">{t("Drop a backup here or")}{" "}
              <TextButton onClick={() => input.current?.click()}>{t("choose a file")}</TextButton>
            </div>
            <div className="max-w-xl text-xs text-muted">{t("Mihon, Tachiyomi and forks, and Suwayomi:") + " "}<code>.tachibk</code> / <code>.proto.gz</code>{" " + t("(Mihon: More → Backup and restore → Create backup). Aidoku:") + " "}<code>.aib</code>{" " + t("(Settings → Backups). Nothing is added until you review the matches and start the import.")}</div>
            <input ref={input} type="file" hidden accept=".tachibk,.gz,.proto,.aib,.json,.plist" onChange={(e) => pick(e.target.files)} />
          </div>
        </Card>
        <AccountCard />
      </div>

      <DataList
        view={view}
        source={source}
        className="mt-6"
        search={false}
        fill={false}
        rowKey={(i) => String(i.id)}
        label={t("Earlier imports")}
        section={{ title: t("Earlier imports") }}
        count={(n) => t("{count} imports", { count: n })}
        actions={(i) => [
          { label: t("Open"), icon: <FolderOpen />, to: `/import/${i.id}` },
          { label: t("Delete import"), icon: <Trash2 />, danger: true, disabled: i.busy, run: () => setDel(i) },
        ]}
        empty={<EmptyState title={t("No imports yet")}>{t("Upload a backup to see how its manga map to your catalogs.")}</EmptyState>}
      />
      <Confirm
        open={!!del}
        title={t("Delete import?")}
        message={t("The import and its matches are removed. Series it already added stay in the library.")}
        confirmLabel={t("Delete")}
        danger
        onClose={() => setDel(null)}
        onConfirm={async () => {
          if (!del) return;
          try {
            await unwrap(api.DELETE("/api/v1/imports/{id}", { params: { path: { id: del.id } } }));
            qc.invalidateQueries({ queryKey: ["imports"] });
          } catch (e) {
            toast.fromError(e, tr("Delete failed"));
          }
          setDel(null);
        }}
      />
    </>
  );
}

/** AccountCard reads a manga site account's lists and progress into a new import. */
function AccountCard() {
  const qc = useQueryClient();
  const toast = useToast();
  const nav = useNavigate();
  const sources = useQuery({ queryKey: ["imports", "accounts"], queryFn: () => unwrap(api.GET("/api/v1/imports/accounts")) });
  const [picked, setPicked] = useState("");
  const [token, setToken] = useState("");
  const list = Array.isArray(sources.data) ? sources.data : [];
  const key = (a: (typeof list)[number]) => `${a.moduleId}:${a.sourceId}`;
  const site = list.find((a) => key(a) === picked) ?? list[0];

  const read = useMutation({
    mutationFn: () => unwrap(api.POST("/api/v1/imports/accounts", { body: { moduleId: site!.moduleId, sourceId: site!.sourceId, token: token.trim() } })),
    onSuccess: (imp) => {
      setToken("");
      qc.invalidateQueries({ queryKey: ["imports"] });
      nav(`/import/${imp.id}`);
    },
    onError: (e) => toast.fromError(e, tr("Couldn't read the account")),
  });

  return (
    <Card title={t("From a site account")}>
      <div className="flex flex-col gap-4">
        <p className="text-sm text-muted">{t("Bring over the manga lists of your account on a manga site and how far you read each title.")}</p>
        {sources.error && <ErrorBox error={sources.error} />}
        {sources.data && list.length === 0 && <p className="text-sm text-muted">{t("None of the enabled sources can read site accounts.")}</p>}
        {site && (
          <form
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (token.trim()) read.mutate();
            }}
          >
            <Field label={t("Site")}>
              <Select value={key(site)} onChange={(e) => setPicked(e.target.value)}>
                {list.map((a) => (
                  <option key={key(a)} value={key(a)}>
                    {a.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={label(site.field)} help={site.secret ? t("Used once to read your lists and progress, then forgotten. It isn't saved on this server.") : undefined}>
              {site.secret ? <SecretInput value={token} onChange={setToken} /> : <Input value={token} onChange={(e) => setToken(e.target.value)} />}
            </Field>
            {site.steps.length > 0 && (
              <details className="rounded-md border border-border bg-panel-2/40 px-3 py-2 text-sm">
                <summary className="cursor-pointer font-medium">{t("How to find it")}</summary>
                <ol className="mt-2 list-decimal space-y-1 pl-5 text-muted">
                  {site.steps.map((step) => (
                    <li key={step}>{label(step)}</li>
                  ))}
                </ol>
              </details>
            )}
            <Button type="submit" variant="primary" className="self-start" loading={read.isPending} disabled={!token.trim()}>
              {t("Read my lists")}
            </Button>
          </form>
        )}
      </div>
    </Card>
  );
}
