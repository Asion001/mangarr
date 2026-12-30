import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, apiUrl, unwrap, type S } from "../../api/client";
import { t } from "../../lib/i18n/core";
import { useToast } from "../../lib/toast";

export type Recycled = S["RecycledResource"];
export type ChapterFile = S["ChapterFile"];
type Tone = "default" | "ok" | "warn" | "err" | "info" | "accent";

/** Why a file is in the recycle bin, in the order the filter shows them. */
export const REASONS = ["reprocessed", "upgraded", "cleaned", "deleted", "series_deleted", "restored_over", "unknown"] as const;

export function reasonLabel(reason: string): string {
  switch (reason) {
    case "reprocessed":
      return t("Reprocessed");
    case "upgraded":
      return t("Replaced by upgrade");
    case "cleaned":
      return t("Cleaned up");
    case "deleted":
      return t("Deleted");
    case "series_deleted":
      return t("Series deleted");
    case "restored_over":
      return t("Replaced by restore");
    default:
      return t("Found in folder");
  }
}

export function reasonTone(reason: string): Tone {
  if (reason === "reprocessed") return "info";
  if (reason === "upgraded") return "ok";
  if (reason === "series_deleted" || reason === "deleted") return "err";
  if (reason === "restored_over") return "accent";
  return "default";
}

/** processingText says what processing a chapter file went through. */
export function processingText(f?: ChapterFile | null): string {
  if (!f) return "—";
  const parts: string[] = [];
  if (f.upscaled) parts.push(f.upscaleModel ? t("Upscaled ({model})", { model: f.upscaleModel }) : t("Upscaled"));
  if (f.format === "avif" || f.format === "jxl") parts.push(f.format.toUpperCase());
  if (parts.length === 0) return t("As downloaded");
  return parts.join(" · ");
}

/** sourceText names where a file came from: "MangaDex · Ashen Scans". */
export const sourceText = (f?: ChapterFile | null) => (f ? [f.sourceName, f.scanlator].filter(Boolean).join(" · ") || "—" : "—");

/** chapterText names a recycled file's chapter: "Ch. 44", or the whole series folder. */
export function chapterText(r: Recycled): string {
  if (r.kind === "folder") return t("Whole series folder");
  if (r.chapter) return t("Ch. {number}", { number: r.chapter });
  return t("Unknown chapter");
}

export const fileName = (r: Recycled) => r.originalRelativePath.split("/").pop() ?? r.originalRelativePath;

/** daysLeft is how many whole days remain before a purge time (0 = today or overdue). */
export function daysLeft(purgeAt?: string | null, now = Date.now()): number | null {
  if (!purgeAt) return null;
  return Math.max(0, Math.ceil((Date.parse(purgeAt) - now) / 86_400_000));
}

export type DownloadVersion = "recycled" | "current" | "both";
type DownloadWhat = { ids: number[] } | { seriesId?: number; title: string; reason?: string; q?: string };

/**
 * downloadUrl is where chosen files, or all of a title's (under the list's
 * filters), download from: the ones in the bin, the library files the same
 * chapters have now, or both.
 */
export function downloadUrl(what: DownloadWhat, version: DownloadVersion = "recycled"): string {
  const query = new URLSearchParams({ version });
  if ("ids" in what) query.set("ids", what.ids.join(","));
  else {
    query.set("series", String(what.seriesId ?? 0));
    query.set("title", what.title);
    if (what.reason) query.set("reason", what.reason);
    if (what.q) query.set("q", what.q);
  }
  return apiUrl(`/api/v1/recycle-bin/download?${query}`);
}

/** startDownload has the browser download a file from a menu, where there is no link to click. */
export function startDownload(url: string) {
  const a = document.createElement("a");
  a.href = url;
  a.download = "";
  document.body.append(a);
  a.click();
  a.remove();
}

type Result = S["RecycleResult"];

/** inParts sends many ids, as many at a time as the server takes. */
async function inParts(ids: number[], send: (ids: number[]) => Promise<Result[]>) {
  const out: Result[] = [];
  for (let i = 0; i < ids.length; i += 500) out.push(...(await send(ids.slice(i, i + 500))));
  return out;
}

/** useRecycleActions restores, reprocesses and deletes recycled files, reporting per-file failures. */
export function useRecycleActions() {
  const qc = useQueryClient();
  const toast = useToast();
  const report = (results: Result[], done: string) => {
    const failed = results.filter((r) => r.error);
    if (failed.length === 0) toast.success(done);
    else toast.error(t("{failed} of {count} failed: {error}", { failed: failed.length, count: results.length, error: failed[0].error ?? "" }));
  };
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["recycle-bin"] });
    qc.invalidateQueries({ queryKey: ["chapters"] });
    qc.invalidateQueries({ queryKey: ["series"] });
  };
  const restore = useMutation({
    mutationFn: (all: number[]) => inParts(all, (ids) => unwrap(api.POST("/api/v1/recycle-bin/restore", { body: { ids } }))),
    onSuccess: (r) => report(r, t("Restored")),
    onError: (e) => toast.fromError(e, t("Could not restore")),
    onSettled: refresh,
  });
  const remove = useMutation({
    mutationFn: (v: { ids?: number[]; all?: boolean }) =>
      v.all ? unwrap(api.DELETE("/api/v1/recycle-bin", { params: { query: { all: true } } })) : inParts(v.ids ?? [], (ids) => unwrap(api.DELETE("/api/v1/recycle-bin", { body: { ids } }))),
    onSuccess: (r) => report(r, t("Deleted from the recycle bin")),
    onError: (e) => toast.fromError(e, t("Could not delete")),
    onSettled: refresh,
  });
  const reprocess = useMutation({
    mutationFn: (run: S["RecycleRun"]) => inParts(run.ids, (ids) => unwrap(api.POST("/api/v1/recycle-bin/reprocess", { body: { ...run, ids } }))),
    onSuccess: (r) => report(r, t("Queued")),
    onError: (e) => toast.fromError(e, t("Could not queue")),
    onSettled: () => {
      refresh();
      qc.invalidateQueries({ queryKey: ["queue"] });
    },
  });
  return { restore, remove, reprocess };
}
