import { label, t as tr, t } from "../../lib/i18n/core";
import { useEffect, useRef, useState } from "react";
import clsx from "clsx";
import { Link, useNavigate, useSearchParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileUp, FolderOpen, Server, Trash2, User } from "lucide-react";
import { api, unwrap, type S } from "../../api/client";
import { Badge, Button, Card, Confirm, EmptyState, ErrorBox, Field, Input, PageHeader, SecretInput, Select } from "../../components/ui";
import { date, relative } from "../../lib/format";
import { DataList } from "../../components/list/DataList";
import { useListView, useLocalList, type Column } from "../../lib/listView";
import { useToast } from "../../lib/toast";
import { MangarrCard } from "./MangarrServer";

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

const ways = [
  { id: "mangarr", label: "Mangarr server", about: "Connect to it, or use its backup file", icon: <Server /> },
  { id: "backup", label: "App backup", about: "Mihon, Tachiyomi, Suwayomi, Aidoku", icon: <FileUp /> },
  { id: "account", label: "Site account", about: "Your lists on a manga site", icon: <User /> },
] as const;

/** ImportsPage starts an import from another server, app or site, and lists earlier ones. */
export function ImportsPage() {
  const { data, isLoading, error } = useImports();
  const qc = useQueryClient();
  const toast = useToast();
  // the choice is in the address, so a link can open one of them
  const [params, setParams] = useSearchParams();
  const from = ways.find((w) => w.id === params.get("from"))?.id ?? "backup";
  const [del, setDel] = useState<ImportResource | null>(null);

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
      <PageHeader title={t("Import library")} subtitle={t("Bring over titles, reading progress and lists.")} />
      <div role="group" aria-label={t("Where to import from")} className="mb-3 grid grid-cols-3 gap-2 md:gap-3">
        {ways.map((w) => (
          <button
            key={w.id}
            type="button"
            aria-pressed={from === w.id}
            onClick={() => setParams({ from: w.id }, { replace: true })}
            className={clsx("flex min-h-21 flex-col items-center justify-center gap-1.5 rounded-lg border px-1 py-3 text-center text-sm md:min-h-18 md:flex-row md:justify-start md:gap-3 md:px-4 md:text-left", from === w.id ? "border-accent bg-accent/10" : "border-border bg-panel hover:bg-panel-2")}
          >
            <span className={clsx("shrink-0 [&>svg]:size-5.5", from === w.id ? "text-accent-2" : "text-muted")}>{w.icon}</span>
            <span className="min-w-0">
              <span className="block font-medium">{label(w.label)}</span>
              <span className="hidden text-muted md:block">{label(w.about)}</span>
            </span>
          </button>
        ))}
      </div>
      {from === "mangarr" ? <MangarrCard /> : from === "account" ? <AccountCard /> : <BackupCard />}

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
          { label: t("Open"), icon: <FolderOpen />, to: `/import/${i.id}`, tap: true },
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

/** BackupCard uploads a backup of another app; the file can also be dropped anywhere on the page. */
function BackupCard() {
  const qc = useQueryClient();
  const toast = useToast();
  const nav = useNavigate();
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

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

  const { mutate, isPending } = upload;
  useEffect(() => {
    const over = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      setDragging(true);
    };
    const leave = (e: DragEvent) => !e.relatedTarget && setDragging(false);
    const drop = (e: DragEvent) => {
      const f = e.dataTransfer?.files[0];
      if (!f) return;
      e.preventDefault();
      setDragging(false);
      if (!isPending) mutate(f);
    };
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
    };
  }, [mutate, isPending]);

  return (
    <Card title={t("From an app backup")} className={dragging ? "border-accent! bg-accent/5!" : undefined}>
      <div className="flex flex-col items-start gap-4">
        <p className="text-sm text-muted">{t("Works with {files} files. Nothing is added until you review the matches.", { files: ".tachibk, .proto.gz, .aib" })}</p>
        <Button variant="primary" className="max-md:h-11 max-md:w-full" icon={<FileUp className="size-4" />} loading={isPending} onClick={() => input.current?.click()}>{t("Choose a backup")}</Button>
        <p className="hidden text-sm text-muted md:block">{t("You can also drop the file anywhere on this page.")}</p>
        <details className="w-full rounded-md border border-border bg-panel-2/40 px-3 text-sm">
          <summary className="cursor-pointer py-2.5 font-medium">{t("How to make a backup")}</summary>
          <dl className="space-y-2 pb-3 text-muted">
            <div><dt className="font-medium text-fg">{t("Mihon, Tachiyomi and its forks")}</dt><dd>{t("More, Backup and restore, Create backup")}</dd></div>
            <div><dt className="font-medium text-fg">{"Suwayomi"}</dt><dd>{t("Settings, Backup, Create backup")}</dd></div>
            <div><dt className="font-medium text-fg">{"Aidoku"}</dt><dd>{t("Settings, Backups")}</dd></div>
          </dl>
        </details>
        <input
          ref={input}
          type="file"
          hidden
          accept=".tachibk,.gz,.proto,.aib,.json,.plist"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) mutate(f);
            e.target.value = ""; // the same file can be chosen again
          }}
        />
      </div>
    </Card>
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
