import { t as tr, t } from "../../lib/i18n/core";
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Download, Play, RefreshCw } from "lucide-react";
import { api, unwrap, type S } from "../../api/client";
import { useProfiles, useRootFolders, useUsers } from "../../api/queries";
import { LibraryButton, LibraryCards } from "../../components/LibraryPicker";
import { Badge, Button, Card, Confirm, ErrorBox, Field, Loading, PageHeader, Select, Spinner, Switch } from "../../components/ui";
import { date } from "../../lib/format";
import { useToast } from "../../lib/toast";
import { ImportEntries } from "./ImportEntries";
import { CopyCard, MangarrOptions } from "./MangarrImport";
import { formatLabel, statusLabel, statusTone } from "./Imports";

type Options = S["ImportOptions"];
type Patch = S["ImportEntriesPatch"];

/** ImportDetailPage reviews how a backup's manga were matched and runs the import. */
export function ImportDetailPage() {
  const id = Number(useParams().id);
  const qc = useQueryClient();
  const toast = useToast();
  const imp = useQuery({ queryKey: ["import", id], queryFn: () => unwrap(api.GET("/api/v1/imports/{id}", { params: { path: { id } } })) });
  const [confirmRun, setConfirmRun] = useState(false);
  const busy = imp.data?.busy || imp.data?.status === "mapping" || imp.data?.status === "running";

  // poll while matching or importing (progress lines aren't pushed as events)
  useEffect(() => {
    if (!busy) return;
    const t = window.setInterval(() => {
      qc.invalidateQueries({ queryKey: ["import", id] });
      qc.invalidateQueries({ queryKey: ["import-entries", id] });
    }, 2000);
    return () => window.clearInterval(t);
  }, [busy, id, qc]);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["import", id] });
    qc.invalidateQueries({ queryKey: ["import-entries", id] });
    qc.invalidateQueries({ queryKey: ["imports"] });
  };
  const patch = async (body: Patch) => {
    try {
      await unwrap(api.PATCH("/api/v1/imports/{id}/entries", { params: { path: { id } }, body }));
      refresh();
    } catch (e) {
      toast.fromError(e, tr("Update failed"));
    }
  };
  const command = async (path: "remap" | "install-extensions" | "run", message: string) => {
    try {
      if (path === "remap") await unwrap(api.POST("/api/v1/imports/{id}/remap", { params: { path: { id } }, body: {} }));
      if (path === "install-extensions") await unwrap(api.POST("/api/v1/imports/{id}/install-extensions", { params: { path: { id } } }));
      if (path === "run") await unwrap(api.POST("/api/v1/imports/{id}/run", { params: { path: { id } } }));
      toast.info(message);
      window.setTimeout(refresh, 300);
    } catch (e) {
      toast.fromError(e, tr("Couldn't start"));
    }
  };

  if (imp.isLoading) return <Loading />;
  if (imp.error) return <ErrorBox error={imp.error} />;
  const d = imp.data!;
  const counts = d.counts;
  const mangarr = d.format === "mangarr";
  const disconnected = mangarr && d.options.chapters === "copy" && !d.connected;
  const selectedReady = (counts["selected:ready"] ?? 0) + (counts["selected:library"] ?? 0) + (counts["selected:failed"] ?? 0);

  return (
    <>
      <Link to="/import" className="mb-2 hidden items-center gap-1 text-xs text-muted hover:text-fg md:inline-flex">
        <ArrowLeft className="size-3.5" />{" " + t("Imports")}</Link>
      <PageHeader
        title={d.fileName}
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            {formatLabel(d)}
            {d.info.backupDate && <span>{(d.format === "account" || d.remoteUrl ? t("· read") : t("· made")) + " "}{date(d.info.backupDate)}</span>}
            <span>· {d.info.entries}{" " + t("manga")}</span>
            <Badge tone={statusTone(d.status)}>{statusLabel(d.status)}</Badge>
            {busy && <Spinner className="size-3.5" />}
            {d.progress && <span className="text-xs">{d.progress}</span>}
          </span>
        }
        actions={
          <>
            <Button icon={<RefreshCw className="size-4" />} disabled={busy} onClick={() => command("remap", t("Matching again"))}>{t("Match again")}</Button>
            {(counts.extension ?? 0) > 0 && (
              <Button icon={<Download className="size-4" />} disabled={busy} onClick={() => command("install-extensions", t("Installing extensions"))}>{t("Install extensions (")}{counts.extension})
              </Button>
            )}
            <Button variant="primary" icon={<Play className="size-4" />} disabled={busy || selectedReady === 0 || disconnected} onClick={() => setConfirmRun(true)}>{t("Import") + " "}{selectedReady}{" " + t("selected")}</Button>
          </>
        }
      />
      {d.error && (
        <div className="mb-4 rounded-md border border-warn/40 bg-warn/10 px-3 py-2 text-sm text-warn">{d.error}</div>
      )}

      {d.copy && <CopyCard imp={d} copy={d.copy} onChanged={refresh} />}
      {mangarr ? (counts.imported ?? 0) < (counts.all ?? 0) && <MangarrOptions imp={d} disabled={!!busy} onSaved={refresh} /> : <OptionsCard imp={d} disabled={busy} onSaved={refresh} />}

      <ImportEntries imp={d} busy={!!busy} patch={patch} />

      <Confirm
        open={confirmRun}
        title={t("Import {count} manga?", { count: selectedReady })}
        message={
          <div className="flex flex-col gap-2 text-sm">
            <p>
              {counts["selected:ready"] ?? 0}{" " + t("series are added,") + " "}{counts["selected:library"] ?? 0}{" " + t("merge into series you already have.")}{(counts["selected:failed"] ?? 0) > 0 && " " + t("{count} that failed before are retried.", { count: counts["selected:failed"] })}
            </p>
            <p className="text-muted">{mangarr && d.options.chapters === "copy"
              ? t("Titles are added first, then the chapter files are copied in the background. You can pause that at any time.")
              : t("Each series' chapters are fetched from its source while importing (with the usual request throttling), so large libraries take a while.")}</p>
          </div>
        }
        confirmLabel={t("Import")}
        onClose={() => setConfirmRun(false)}
        onConfirm={() => {
          setConfirmRun(false);
          command("run", t("Import started"));
        }}
      />
    </>
  );
}

function OptionsCard({ imp, disabled, onSaved }: { imp: S["ImportResource"]; disabled: boolean; onSaved: () => void }) {
  const toast = useToast();
  const { data: roots } = useRootFolders();
  const { data: profiles } = useProfiles();
  const { data: users } = useUsers();
  const [o, setO] = useState<Options>(imp.options);
  useEffect(() => setO(imp.options), [imp.options]);
  const save = async (next: Options) => {
    setO(next);
    try {
      await unwrap(api.PUT("/api/v1/imports/{id}/options", { params: { path: { id: imp.id } }, body: next }));
      onSaved();
    } catch (e) {
      toast.fromError(e, tr("Couldn't save options"));
    }
  };
  const set = <K extends keyof Options>(k: K, v: Options[K]) => save({ ...o, [k]: v });
  const cats = imp.info.categories ?? [];
  const account = imp.format === "account";
  // an import of requests: nothing was read, the lists are who asked
  const requests = imp.format === "requests";
  const catRule = (c: string) => o.categories?.[c] ?? {};
  const above = { label: tr("Library above"), detail: roots?.find((r) => r.id === o.rootFolderId)?.name ?? tr("not chosen") };
  const setCat = (c: string, patch: Partial<S["ImportCategory"]>) => save({ ...o, categories: { ...(o.categories ?? {}), [c]: { ...catRule(c), ...patch } } });

  return (
    <Card title={t("Import options")}>
      <div className="mb-4">
        <div className="mb-2 text-sm font-medium">{t("Library")}</div>
        <LibraryCards value={o.rootFolderId} disabled={disabled} onChange={(id) => set("rootFolderId", id)} />
      </div>
      <fieldset disabled={disabled} className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        <Field label={t("Profile")}>
          <Select value={o.profileId || profiles?.find((p) => p.isDefault)?.id || 0} onChange={(e) => set("profileId", Number(e.target.value))}>
            {profiles?.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
                {p.isDefault ? tr(" (default)") : ""}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t("Monitor")} help={t("From the first unread: chapters after the last one you read are downloaded.")}>
          <Select value={o.monitor} onChange={(e) => set("monitor", e.target.value as Options["monitor"])}>
            <option value="unread">{t("From the first unread chapter")}</option>
            <option value="all">{t("All chapters")}</option>
            <option value="future">{t("Only new chapters")}</option>
            <option value="none">{t("Nothing")}</option>
          </Select>
        </Field>
        <div className="flex flex-col gap-2">
          <Switch checked={o.searchMissing} onChange={(v) => set("searchMissing", v)} label={t("Download monitored chapters right away")} />
          <Switch checked={o.monitorNew === "all"} onChange={(v) => set("monitorNew", v ? "all" : "none")} label={t("Monitor new chapters")} />
          {!account && !requests && <Switch checked={o.onlyFavorites} onChange={(v) => set("onlyFavorites", v)} label={t("Only library manga (not history)")} />}
          {requests && <Switch checked={!!o.tellRequesters} onChange={(v) => set("tellRequesters", v)} label={t("Tell requesters once, with a list")} />}
        </div>
        {!requests && (
        <div className="flex flex-col gap-2">
          <Switch checked={o.readState} onChange={(v) => set("readState", v)} label={t("Import read chapters")} />
          {o.readState && (
            <Field label={t("Whose progress")}>
              <Select value={o.userId} disabled={!!imp.requestedBy} title={imp.requestedBy ? t("The user who asked for this import gets the progress.") : undefined} onChange={(e) => set("userId", Number(e.target.value))}>
                {!o.userId && <option value={0}>{t("The first administrator")}</option>}
                {users?.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.displayName || u.username}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          {o.readState && (
            <Switch checked={o.pushProgress} onChange={(v) => set("pushProgress", v)} label={t("Mark them read in Komga/Kavita once downloaded")} />
          )}
        </div>
        )}
        {!requests && (
        <div className="flex flex-col gap-2">
          <Switch checked={o.matchMetadata} onChange={(v) => set("matchMetadata", v)} label={t("Link metadata (tracker ids, titles)")} />
          {!account && <Switch checked={o.findByTitle} onChange={(v) => set("findByTitle", v)} label={t("Search by title when a source can't be matched")} />}
          {!account && <Switch checked={o.blockScanlators} onChange={(v) => set("blockScanlators", v)} label={t("Keep excluded scanlators blocked")} />}
          <Switch checked={o.categoryTags} onChange={(v) => set("categoryTags", v)} label={account ? t("Tag series with their lists") : t("Tag series with their categories")} />
        </div>
        )}
      </fieldset>
      {cats.length > 0 && !requests && (
        <div className="mt-4">
          <div className="mb-2 text-sm font-medium">{account ? t("Lists") : t("Categories")}</div>
          <div className="grid gap-2">
            {cats.map((c) => (
              <div key={c} className="flex flex-wrap items-center gap-2 text-sm">
                <span className="w-40 truncate font-medium">{c}</span>
                <LibraryButton disabled={disabled || catRule(c).skip} value={catRule(c).rootFolderId ?? 0} inherit={above} onChange={(id) => setCat(c, { rootFolderId: id })} />
                <Select className="w-auto max-w-full" disabled={disabled || catRule(c).skip} value={catRule(c).profileId ?? 0} onChange={(e) => setCat(c, { profileId: Number(e.target.value) })}>
                  <option value={0}>{t("Profile above")}</option>
                  {profiles?.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </Select>
                <Switch checked={!!catRule(c).skip} disabled={disabled} onChange={(v) => setCat(c, { skip: v })} label={t("Skip")} />
              </div>
            ))}
          </div>
        </div>
      )}
    </Card>
  );
}
