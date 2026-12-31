import { ArrowDownToLine, ArrowUpToLine, BookOpen, Check, CheckCheck, Download, Eye, EyeOff, HelpCircle, History, List, Pause, Play, RotateCcw, Search, Smartphone, Star, StarOff, Trash2 } from "lucide-react";
import { type Chapter } from "../../api/client";
import type { RowAction } from "../../components/list/actions";
import { Badge, Progress } from "../../components/ui";
import { t } from "../../lib/i18n/core";
import { bytes } from "../../lib/format";
import { chapterState } from "../../lib/names";
import { saving, useSavedChapters } from "../../lib/offline/store";

/** readable: downloaded, or a source to stream it from. */
export const readable = (c: Chapter) => !!c.file || c.releases.length > 0;

/** isRead: everyone who opened it finished it (for a user account, that's you). */
export const isRead = (c: Chapter) => c.readBy.length > 0 && c.readBy.every((r) => r.completed);

const activeJob = (c: Chapter) => !!c.job && !["completed", "failed"].includes(c.job.status);

export const deletableFile = (c: Chapter) => !!c.file && !activeJob(c);

const failed = (c: Chapter) => c.job?.status === "failed" || c.state === "failed";

/** unavailable: nothing downloaded and no source to get it from. */
const unavailable = (c: Chapter) => !readable(c) && !activeJob(c) && c.state !== "cleaned";

/** sourceOf names where the chapter's file came from, or would come from. */
export const sourceOf = (c: Chapter) => c.file?.sourceName || [...c.releases].filter((r) => !r.removed && !r.blocklisted).sort((a, b) => a.priority - b.priority)[0]?.sourceName || "";

/** ChapterName is the number, with the title under it when there is one. */
export function ChapterName({ chapter: c, faint }: { chapter: Chapter; faint?: boolean }) {
  return (
    <span className="block min-w-0 flex-1">
      <span className={faint ? "block text-muted" : "block font-medium"}>{c.volume && <span className="font-normal text-muted">{t("Vol. {volume}", { volume: c.volume })} </span>}{t("Chapter {number}", { number: c.number })}</span>
      {/* a long name takes the room there is, but never makes the column wider */}
      {c.title && <span className="block w-0 min-w-full truncate text-xs text-muted">{c.title}</span>}
    </span>
  );
}

/** ReadingState is all a reader needs to know: read, how far, new, or saved here. */
export function ReadingState({ chapter: c }: { chapter: Chapter }) {
  const saved = useSavedChapters()[c.id];
  const mine = c.readBy.find((r) => !r.completed && r.page > 0);
  const pages = c.file?.pageCount ?? 0;
  if (isRead(c)) return <span className="inline-flex items-center gap-1.5 text-[13px] text-muted"><Check className="size-3.5 text-ok" aria-hidden />{t("Read")}</span>;
  if (mine) return (
    <span className="inline-flex items-center gap-2.5 text-[13px]">
      {pages > 0 && <span className="w-18"><Progress value={(100 * mine.page) / pages} /></span>}
      {pages > 0 ? t("Page {page} of {pages}", { page: mine.page, pages }) : t("page {page}", { page: mine.page })}
    </span>
  );
  if (saved && !saving(saved)) return <span className="inline-flex items-center gap-1.5 text-[13px] text-ok"><Smartphone className="size-3.5" aria-hidden />{t("Saved here")}</span>;
  if (c.new) return <Badge tone="info">{t("New")}</Badge>;
  if (unavailable(c)) return <span className="text-[13px] text-muted">{t("No source has it yet")}</span>;
  return null;
}

const jobTone: Record<string, "info" | "accent" | "warn"> = { processing: "accent", paused: "warn" };

/** FileState is the chapter's download, for managing; short leaves the reason of a failure to the row's line. */
export function FileState({ chapter: c, queuePaused, short }: { chapter: Chapter; queuePaused?: boolean; short?: boolean }) {
  const job = activeJob(c) ? c.job! : undefined;
  if (job) {
    const waits = queuePaused && job.status === "queued";
    return (
      <span className="inline-flex items-center gap-2.5">
        <Badge tone={waits ? "warn" : jobTone[job.status] ?? "info"}><span className="inline-block first-letter:uppercase">{chapterState(c.state)}</span>{waits && ` · ${t("paused")}`}</Badge>
        {["downloading", "processing", "importing"].includes(job.status) && <span className="w-14"><Progress value={job.progress} /></span>}
      </span>
    );
  }
  if (c.file) return c.file.processState === "failed"
    ? <Why label={t("processing failed")} why={short ? "" : c.file.processError} />
    : <Badge tone="ok">{t("Downloaded")}</Badge>;
  if (c.state === "cleaned") return <Badge><span className="inline-block first-letter:uppercase">{chapterState(c.state)}</span></Badge>;
  if (failed(c)) return <Why label={t("Failed")} why={short ? "" : c.job?.error} />;
  return unavailable(c) ? <Badge tone="warn">{t("No source has it")}</Badge> : <Badge>{t("Not downloaded")}</Badge>;
}

function Why({ label, why }: { label: string; why?: string }) {
  return (
    <span className="block">
      <Badge tone="err">{label}</Badge>
      {why && <span className="block max-w-72 truncate text-xs text-err" title={why}>{why}</span>}
    </span>
  );
}

/** FileSize is "38 MB, 24 pages", or a dash. */
export function FileSize({ chapter: c }: { chapter: Chapter }) {
  if (!c.file) return <span className="text-muted">—</span>;
  return <>{t("{size}, {count} pages", { size: bytes(c.file.size), count: c.file.pageCount })}</>;
}

export type ChapterHandlers = {
  manage: boolean;
  next?: boolean;
  saved?: boolean;
  /** canSave: this browser can keep chapters for reading offline */
  canSave?: boolean;
  /** versions: how many earlier versions of the file the recycle bin holds */
  versions?: number;
  /** queues: may move jobs in the queue */
  queues?: boolean;
  save: (c: Chapter) => void;
  unsave: (c: Chapter) => void;
  mark: (c: Chapter, read: boolean, scope?: "chapter" | "previous") => void;
  search: (id: number) => void;
  restore: (c: Chapter) => void;
  monitor: (id: number, monitored: boolean) => void;
  queue: (job: number, action: "top" | "bottom" | "pause" | "resume") => void;
  explain: (c: Chapter) => void;
  details: (c: Chapter) => void;
  showVersions?: (c: Chapter) => void;
  remove?: (id: number) => void;
};

/**
 * chapterActions is what a chapter offers. Its main action is reading, or
 * while managing whatever gets the file; the rest wait in the menu.
 */
export function chapterActions(c: Chapter, h: ChapterHandlers): RowAction[] {
  const read = isRead(c);
  const started = c.readBy.some((r) => !r.completed && r.page > 1);
  const out: (RowAction | false | undefined)[] = [];
  if (h.manage && !activeJob(c) && !c.file) out.push(
    c.state === "cleaned" ? { main: true, label: t("Restore"), icon: <RotateCcw />, run: () => h.restore(c) }
    : unavailable(c) ? { main: true, label: t("Search"), icon: <Search />, run: () => h.search(c.id) }
    : { main: true, label: failed(c) ? t("Try again") : t("Download"), icon: <Download />, run: () => h.search(c.id) },
  );
  if (readable(c)) out.push(
    { main: !h.manage, primary: !h.manage && h.next, label: h.next ? t("Continue") : read ? t("Read again") : t("Read"), icon: <BookOpen />, to: `/read/${c.id}`, tap: true },
    started && { label: t("Start again from page 1"), icon: <RotateCcw />, to: `/read/${c.id}?page=1` },
    h.canSave && (h.saved
      ? { label: t("Remove from this device"), icon: <Smartphone />, run: () => h.unsave(c) }
      : { label: t("Save on this device"), icon: <Smartphone />, run: () => h.save(c) }),
  );
  out.push(
    read ? { label: t("Mark unread"), icon: <EyeOff />, run: () => h.mark(c, false) } : { label: t("Mark read"), icon: <Eye />, run: () => h.mark(c, true) },
    { label: t("Mark previous chapters read"), icon: <CheckCheck />, run: () => h.mark(c, true, "previous") },
    { label: t("Mark previous chapters unread"), icon: <EyeOff />, run: () => h.mark(c, false, "previous") },
    { label: c.releases.length > 1 ? t("Compare {count} releases", { count: c.releases.length }) : t("Chapter details"), icon: <List />, run: () => h.details(c) },
  );
  if (h.manage) {
    const job = activeJob(c) && h.queues ? c.job! : undefined;
    out.push(
      job && { label: t("Move to the top of the queue"), icon: <ArrowUpToLine />, run: () => h.queue(job.id, "top") },
      job && { label: t("Move to the end of the queue"), icon: <ArrowDownToLine />, run: () => h.queue(job.id, "bottom") },
      job && (job.status === "paused"
        ? { label: t("Resume"), icon: <Play />, run: () => h.queue(job.id, "resume") }
        : { label: t("Pause"), icon: <Pause />, run: () => h.queue(job.id, "pause") }),
      !!c.file && !activeJob(c) && { label: t("Search for a better release"), icon: <Search />, run: () => h.search(c.id) },
      !!h.versions && !!h.showVersions && { label: h.versions === 1 ? t("1 earlier version") : t("{count} earlier versions", { count: h.versions }), icon: <History />, run: () => h.showVersions!(c) },
      { label: t("Why (not) downloaded?"), icon: <HelpCircle />, run: () => h.explain(c) },
      { label: c.monitored ? t("Stop monitoring") : t("Monitor"), icon: c.monitored ? <StarOff /> : <Star />, run: () => h.monitor(c.id, !c.monitored) },
      !!h.remove && deletableFile(c) && { label: t("Delete chapter file"), icon: <Trash2 />, danger: true, run: () => h.remove!(c.id) },
    );
  }
  return out.filter((a): a is RowAction => !!a);
}

/** readingWords is ReadingState as text, for a phone's row and for filters. */
export function readingWords(c: Chapter): string {
  const mine = c.readBy.find((r) => !r.completed && r.page > 0);
  if (isRead(c)) return t("Read");
  if (mine) return c.file?.pageCount ? t("Page {page} of {pages}", { page: mine.page, pages: c.file.pageCount }) : t("page {page}", { page: mine.page });
  if (c.new) return t("New");
  return unavailable(c) ? t("No source has it yet") : "";
}

/** fileKind sorts a chapter's download into the few kinds the Status filter knows. */
export function fileKind(c: Chapter): "downloaded" | "queued" | "failed" | "deleted" | "unavailable" | "missing" {
  if (activeJob(c)) return "queued";
  if (c.file) return "downloaded";
  if (c.state === "cleaned") return "deleted";
  if (failed(c)) return "failed";
  return unavailable(c) ? "unavailable" : "missing";
}

/** fileWords is FileState as text. */
export function fileWords(c: Chapter): string {
  switch (fileKind(c)) {
    case "downloaded": return t("Downloaded");
    case "failed": return t("Failed");
    case "unavailable": return t("No source has it");
    case "missing": return t("Not downloaded");
    default: return chapterState(c.state);
  }
}
