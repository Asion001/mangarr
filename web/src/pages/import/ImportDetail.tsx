import { t as tr, t } from "../../lib/i18n/core";
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Download, Library, Play, RefreshCw, RotateCcw } from "lucide-react";
import { api, unwrap, type S } from "../../api/client";
import type { RowAction } from "../../components/list/actions";
import { Badge, Button, ButtonLink, Confirm, ErrorBox, Loading, PageHeader, Spinner } from "../../components/ui";
import { date } from "../../lib/format";
import { useMedia } from "../../lib/media";
import { useToast } from "../../lib/toast";
import { ImportEntries } from "./ImportEntries";
import { ImportOptions } from "./ImportOptions";
import { CopyCard, MangarrOptions } from "./MangarrImport";
import { formatLabel, statusLabel, statusTone } from "./Imports";

type Patch = S["ImportEntriesPatch"];

/** ImportDetailPage reviews how a backup's manga were matched and runs the import. */
export function ImportDetailPage() {
  const id = Number(useParams().id);
  const qc = useQueryClient();
  const toast = useToast();
  const imp = useQuery({ queryKey: ["import", id], queryFn: () => unwrap(api.GET("/api/v1/imports/{id}", { params: { path: { id } } })) });
  const [confirmRun, setConfirmRun] = useState(false);
  const phone = !useMedia("(min-width: 768px)");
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
  const failed = counts["selected:failed"] ?? 0;
  const selectedReady = (counts["selected:ready"] ?? 0) + (counts["selected:library"] ?? 0) + failed;
  // a finished import with nothing new chosen has only its failed manga left to try
  const finished = d.status === "done" && selectedReady === failed;
  const run = () => command("run", t("Import started"));
  const cantRun = !!busy || selectedReady === 0 || disconnected;
  const more: RowAction[] = [
    { label: t("Match again"), icon: <RefreshCw />, disabled: !!busy, run: () => command("remap", t("Matching again")) },
    ...((counts.extension ?? 0) > 0 ? [{ label: counts.extension === 1 ? t("Install 1 extension") : t("Install {count} extensions", { count: counts.extension }), icon: <Download />, main: true, disabled: !!busy, run: () => command("install-extensions", t("Installing extensions")) }] : []),
  ];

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
        // a phone has these in the list's menu, and Import in the bar at the bottom
        actions={!phone && (
          <>
            {more.map((a) => <Button key={a.label} icon={<span className="[&>svg]:size-4">{a.icon}</span>} disabled={a.disabled} onClick={() => a.run?.()}>{a.label}</Button>)}
            {!finished && <Button variant="primary" icon={<Play className="size-4" />} disabled={cantRun} onClick={() => setConfirmRun(true)}>{t("Import {count} manga", { count: selectedReady.toLocaleString() })}</Button>}
          </>
        )}
      />
      {d.error && (
        <div className="mb-4 rounded-md border border-warn/40 bg-warn/10 px-3 py-2 text-sm text-warn">{d.error}</div>
      )}

      {d.status === "done" && <ResultCard counts={counts} retry={finished && failed > 0 ? run : undefined} disabled={cantRun} />}
      {d.copy && <CopyCard imp={d} copy={d.copy} onChanged={refresh} />}
      {mangarr ? (counts.imported ?? 0) < (counts.all ?? 0) && <MangarrOptions imp={d} disabled={!!busy} onSaved={refresh} /> : <ImportOptions imp={d} disabled={!!busy} finished={finished} onSaved={refresh} />}

      <ImportEntries imp={d} busy={!!busy} patch={patch} finished={finished} more={more} />

      {phone && !finished && (
        <div role="region" aria-label={t("Import")} className="sticky bottom-(--tabbar-h) z-10 -mx-4 mt-4 flex items-center gap-3 border-t border-border bg-panel-2/95 px-4 py-3 backdrop-blur">
          <div className="min-w-0 flex-1">
            <p className="font-semibold">{t("{count} of {total} chosen", { count: (counts.selected ?? 0).toLocaleString(), total: (counts.all ?? 0).toLocaleString() })}</p>
            {(counts.review ?? 0) > 0 && <p className="text-sm text-muted">{t("{count} to review", { count: counts.review })}</p>}
          </div>
          <Button variant="primary" className="h-12! text-base!" icon={<Play className="size-4" />} disabled={cantRun} onClick={() => setConfirmRun(true)}>{t("Import {count}", { count: selectedReady.toLocaleString() })}</Button>
        </div>
      )}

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
          void run();
        }}
      />
    </>
  );
}

/** ResultCard says how a finished import went and what to do next. */
function ResultCard({ counts, retry, disabled }: { counts: Record<string, number>; retry?: () => void; disabled: boolean }) {
  const imported = counts.imported ?? 0;
  const failed = counts.failed ?? 0;
  const left = (counts.all ?? 0) - imported - failed;
  return (
    <section aria-label={t("Result")} className="mb-4 flex flex-wrap items-center gap-x-6 gap-y-3.5 rounded-lg border border-border bg-panel p-4">
      <div className="min-w-0 flex-1 basis-60">
        <h2 className="font-semibold">{failed > 0 ? t("{count} imported, {failed} failed", { count: imported.toLocaleString(), failed: failed.toLocaleString() }) : t("{count} imported", { count: imported.toLocaleString() })}</h2>
        {left > 0 && <p className="mt-0.5 text-sm text-muted">{t("Left out: {count}", { count: left.toLocaleString() })}</p>}
      </div>
      <div className="flex gap-2 max-md:w-full max-md:*:h-11 max-md:*:flex-1">
        <ButtonLink to="/" variant="primary" icon={<Library className="size-4" />}>{t("Open library")}</ButtonLink>
        {retry && <Button icon={<RotateCcw className="size-4" />} disabled={disabled} onClick={retry}>{t("Retry failed ({count})", { count: counts["selected:failed"] ?? 0 })}</Button>}
      </div>
    </section>
  );
}
