import { useUIMode } from "../../lib/uiPreferences";
import { useDocumentTitle } from "../../lib/documentTitle";
import { useBack } from "../../lib/navigation";
import { label, t as tr, t } from "../../lib/i18n/core";
import { formatName } from "../../lib/names";
import { useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { ArrowLeft, Plus, BookOpen, ChevronDown, Eye, EyeOff, FilePen, Languages, HardDrive, MoreHorizontal, Pencil, RefreshCw, Search, Sparkles, Trash2, FileSearch, BookText, Link2, Unlink } from "lucide-react";
import { ApiError, apiUrl, type Chapter, type S, type Series } from "../../api/client";
import { useChapters, usePushCommand, useSeries, useSeriesList } from "../../api/queries";
import { Cover } from "../../components/Cover";
import { likelySame, TitleSearch } from "../../components/TitlePicker";
import { Badge, Button, ButtonLink, Confirm, EmptyState, ErrorBox, Loading, Menu, Modal, Switch, type MenuItem } from "../../components/ui";
import { languageName } from "../../lib/format";
import { genreName } from "../../lib/genres";
import { useToast } from "../../lib/toast";
import { SourcesPanel } from "./SourcesPanel";
import { ChaptersTable } from "./ChaptersTable";
import { readable } from "./chapterCells";
import { EditSeriesModal } from "./EditSeriesModal";
import { MetadataModal, type MetadataTab } from "./MetadataModal";
import { RenameModal } from "./Organize";
import { useAccount } from "../../lib/account";
import { AddLanguageModal, RequestLanguageModal } from "./AddLanguage";
import { AddPreviewButton, SampleChapters } from "./Preview";
import { AdaptationsChip } from "./Adaptations";
import { ReleaseLine } from "./ReleaseSchedule";
import { RequestDownloadButton, waitingChapters } from "./RequestDownload";
import { capital, Dot, Facts, FollowButton, statusClass } from "./SeriesFacts";
import { useSeriesActions } from "./useSeriesActions";
import { ListsButton } from "./ListsButton";
import { Recommendations } from "./Recommendations";
import { RatingChip, RatingPanel } from "./Ratings";
import { SeriesSoundtrack } from "./Soundtrack";
import { useSpotifyReturn } from "../../lib/soundtrack/spotify";

export function SeriesDetail() {
  const id = Number(useParams().id);
  const { data: s, isLoading, error } = useSeries(id);
  const { data: chapters } = useChapters(id);
  useDocumentTitle(s?.displayTitle || s?.title);
  const back = useBack("/");
  const push = usePushCommand();
  const { can, account } = useAccount();
  useSpotifyReturn();
  const { editing } = useUIMode();
  // a preview is read-only until it is added
  const manage = can("library.edit") && editing && !s?.preview;
  const adds = can("library.add") && editing && !s?.preview;
  const deletes = can("library.delete");
  const actions = useSeriesActions(id);
  const toast = useToast();
  const nav = useNavigate();
  const [edit, setEdit] = useState(false);
  const [metadata, setMetadata] = useState<MetadataTab | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [del, setDel] = useState(false);
  const [deleteFiles, setDeleteFiles] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [showDesc, setShowDesc] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const [grouping, setGrouping] = useState(false);
  const { data: library } = useSeriesList(manage && grouping); // for its suggestions
  const [groupTarget, setGroupTarget] = useState<Series | null>(null);
  const [groupBusy, setGroupBusy] = useState(false);
  const [addingLang, setAddingLang] = useState(false);
  // a request for another language, opened from Requests: ?addLanguage=xx&request=id
  const [params, setParams] = useSearchParams();
  const requestedLang = params.get("addLanguage") ?? "";
  const fulfils = Number(params.get("request") ?? 0);
  const handlesRequests = can(["library.add", "requests.manage"]) && !s?.preview;
  const closeRequested = () => {
    const next = new URLSearchParams(params);
    next.delete("addLanguage");
    next.delete("request");
    setParams(next, { replace: true });
  };
  // people who can't add a language ask for one
  const asksLang = !adds && !s?.preview && can("requests.create") && account?.kind === "user";

  if (isLoading) return <Loading />;
  if (!(id > 0) || (error instanceof ApiError && error.status === 404))
    return (
      <EmptyState title={t("This title isn't in the library")} icon={<BookOpen className="size-6" />}>
        <p className="mb-3">{t("It may have been removed, or the link is wrong.")}</p>
        <ButtonLink to="/">{t("Open the library")}</ButtonLink>
      </EmptyState>
    );
  if (error || !s) return <ErrorBox error={error ?? t("Series not found")} />;
  const readTarget = readTargetOf(chapters, s.reading?.nextUnread);
  const waiting = asksLang ? waitingChapters(chapters) : 0;

  const { setMonitored } = actions;
  const remove = async () => {
    setDeleting(true);
    const removed = await actions.remove(s.title, deleteFiles);
    setDeleting(false);
    if (removed) nav("/");
  };
  const setWork = async (workId: number) => {
    setGroupBusy(true);
    if (await actions.setWork(workId)) {
      setGrouping(false);
      setGroupTarget(null);
    }
    setGroupBusy(false);
  };

  const md = s.metadata;
  const tags = titleTags(md);
  const follows = account?.kind === "user" && !s.preview;
  const lists = !!account && !s.preview;
  const manageItems: MenuItem[] = [
    { label: t("Edit…"), icon: <Pencil className="size-4" />, onSelect: () => setEdit(true) },
    { label: t("Metadata…"), icon: <BookText className="size-4" />, onSelect: () => setMetadata("pick") },
    s.monitored
      ? { label: t("Stop monitoring"), icon: <EyeOff className="size-4" />, onSelect: () => void setMonitored(false) }
      : { label: t("Monitor"), icon: <Eye className="size-4" />, onSelect: () => void setMonitored(true) },
    { section: t("Find") },
    { label: t("Refresh sources"), icon: <RefreshCw className="size-4" />, onSelect: () => push.mutate({ name: "RefreshSeries", body: { seriesId: id }, label: t("Refreshing sources") }) },
    { label: t("Search missing chapters"), icon: <Search className="size-4" />, onSelect: () => push.mutate({ name: "SearchMissing", body: { seriesId: id }, label: t("Searching missing chapters") }) },
    { label: t("Refresh metadata"), icon: <BookText className="size-4" />, onSelect: () => push.mutate({ name: "RefreshMetadata", body: { seriesId: id }, label: t("Refreshing metadata") }) },
    { section: t("Files") },
    { label: t("Rescan disk"), icon: <FileSearch className="size-4" />, onSelect: () => push.mutate({ name: "DiskScan", body: { seriesId: id }, label: t("Scanning files") }) },
    { label: t("Rename files…"), icon: <FilePen className="size-4" />, onSelect: () => setRenaming(true) },
    { label: t("Process downloaded chapters"), icon: <Sparkles className="size-4" />, onSelect: () => push.mutate({ name: "ProcessExisting", body: { seriesId: id }, label: t("Downloaded chapters will be processed in the background") }) },
    { label: t("Copy folder path"), icon: <HardDrive className="size-4" />, onSelect: () => void navigator.clipboard.writeText(s.fullPath ?? "").then(() => toast.success(t("Folder path copied"), s.fullPath), () => toast.info(s.fullPath ?? "")), hidden: !s.fullPath },
    { section: t("Editions") },
    { label: t("Group with another language…"), icon: <Link2 className="size-4" />, onSelect: () => setGrouping(true) },
    { label: t("Separate edition"), icon: <Unlink className="size-4" />, onSelect: () => void setWork(0), hidden: (s.editions?.length ?? 0) <= 1 },
    { section: "" },
    { label: t("Delete series…"), icon: <Trash2 className="size-4" />, onSelect: () => setDel(true), danger: true, hidden: !deletes },
  ];
  const editions = s.editions ?? [];
  // the name in the interface language; title stays the edition's own
  const name = s.displayTitle || s.title;
  const current = editions.find((edition) => edition.id === id);
  const langName = current?.language ? languageName(current.language) : s.language ? languageName(s.language) : "";
  const credits = [...new Set([...(md.authors ?? []), ...(md.artists ?? [])])];
  const showsRead = account?.kind === "user" || s.stats.readCount > 0;
  return (
    <>
      {/* phones have Back in the top bar */}
      <button onClick={back} className="mb-4 hidden items-center gap-1.5 rounded-md py-1 text-sm text-muted hover:text-fg md:inline-flex"><ArrowLeft className="size-4" />{t("Back")}</button>
      {/* on a phone the cover sits beside the title and everything else runs full width under them */}
      <div className="mb-6 grid grid-cols-[6.5rem_minmax(0,1fr)] gap-4 sm:flex sm:items-start sm:gap-9">
        {manage ? (
          <button type="button" onClick={() => setMetadata("pick")} title={t("Change the cover…")} className="w-full rounded-lg sm:w-50 sm:flex-none">
            <Cover src={apiUrl(s.coverUrl)} alt={name} className="aspect-[2/3] w-full rounded-lg" />
          </button>
        ) : (
          <Cover src={apiUrl(s.coverUrl)} alt={name} className="aspect-[2/3] w-full rounded-lg sm:w-50 sm:flex-none" />
        )}
        <div className="contents sm:flex sm:min-w-0 sm:flex-1 sm:flex-col sm:gap-4 sm:pt-1">
          <div className="flex min-w-0 flex-col gap-2 self-end sm:self-auto">
            {s.preview && <p role="status" className="inline-flex items-center gap-1.5 text-xs font-medium text-info"><Eye className="size-3.5" aria-hidden />{t("Preview, not in your library")}</p>}
            <h1 className="text-xl font-bold leading-tight sm:text-3xl">{name}</h1>
            {editions.length > 1 && s.workTitle && s.workTitle !== name && <p className="text-sm text-muted">{s.workTitle}</p>}
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-sm text-muted">
              {s.status && (
                <span className={`inline-flex items-center gap-1.5 ${statusClass[s.status] ?? ""}`}>
                  <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />{label(capital(s.status))}
                </span>
              )}
              {(md.format || md.year) && <Dot>{[md.format ? formatName(md.format) : "", md.year ? String(md.year) : ""].filter(Boolean).join(", ")}</Dot>}
              <RatingChip series={s} sites={s.preview} className={s.preview ? "lg:hidden" : undefined} />
              {credits.length > 0 && <Dot>{credits.slice(0, 2).join(", ")}</Dot>}
              {editions.length > 1 || adds || asksLang ? (
                <Menu
                  size="sm"
                  label={langName || t("Language")}
                  icon={<Languages className="size-3.5" />}
                  items={[
                    { section: t("Language editions") },
                    ...editions.map((edition) => ({
                      label: (edition.language ? languageName(edition.language) : "?") + (edition.title !== s.title ? ` · ${edition.title}` : "") + (edition.id === id ? " ✓" : ""),
                      onSelect: () => nav(`/series/${edition.id}`),
                    })),
                    { label: adds ? t("Add language") : t("Ask for a language"), icon: <Plus className="size-4" />, onSelect: () => setAddingLang(true), hidden: !(adds || asksLang) },
                  ]}
                />
              ) : (
                langName && <Dot>{langName}</Dot>
              )}
              {manage && !s.monitored && <Badge tone="warn">{tr("Unmonitored")}</Badge>}
              <AdaptationsChip adaptations={s.adaptations ?? []} />
            </div>
          </div>
          {(readTarget || waiting > 0 || follows || lists || manage || s.preview) && (
            <div className="col-span-2 flex flex-wrap items-center gap-2">
              {readTarget && (
                <Link to={`/read/${readTarget.id}`} className="inline-flex h-11 basis-full items-center justify-center gap-2 whitespace-nowrap rounded-md bg-primary px-5 text-sm font-semibold text-white hover:bg-primary-hover sm:basis-auto">
                  <BookOpen className="size-4" /> {readTarget.label}
                </Link>
              )}
              {s.preview && <AddPreviewButton seriesId={id} title={s.title} className="h-11 basis-full px-5 sm:basis-auto" />}
              {waiting > 0 && <RequestDownloadButton seriesId={id} waiting={waiting} />}
              {follows && <FollowButton seriesId={id} following={s.following} />}
              {lists && <ListsButton seriesId={id} />}
              {manage && <Menu className="h-11 px-3" label={<span className="sr-only">{t("Manage")}</span>} icon={<MoreHorizontal className="size-4" />} align="right" items={manageItems} />}
            </div>
          )}
          {s.preview && md.description ? (
            <p className="col-span-2 max-w-[70ch] whitespace-pre-line text-sm leading-relaxed text-fg/85">{md.description}</p>
          ) : md.description && (
            <p className={`col-span-2 max-w-[70ch] cursor-pointer whitespace-pre-line text-sm leading-relaxed text-fg/85 ${showDesc ? "" : "line-clamp-3"}`} onClick={() => setShowDesc(!showDesc)}>
              {md.description}
            </p>
          )}
          {s.preview && (md.genres ?? []).length > 0 && (
            <ul aria-label={t("Genres")} className="col-span-2 flex flex-wrap gap-1.5">
              {(md.genres ?? []).map((g) => <li key={g} className="inline-flex h-7 items-center rounded-full bg-panel-2 px-2.5 text-xs font-medium text-fg/80">{genreName(g)}</li>)}
            </ul>
          )}
          <div className="col-span-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-muted">
            {showsRead && (
              <>
                <span className="block h-1 w-28 overflow-hidden rounded-full bg-border" aria-hidden="true">
                  <span className="block h-full rounded-full bg-accent" style={{ width: `${s.stats.chapterCount ? Math.min(100, (100 * s.stats.readCount) / s.stats.chapterCount) : 0}%` }} />
                </span>
                <span className="text-fg/85">{t("{read} of {total} read", { read: s.stats.readCount, total: s.stats.chapterCount })}</span>
              </>
            )}
            {manage && s.stats.missingCount > 0 && !s.preview && <Dot className="text-warn">{t("{count} not downloaded", { count: s.stats.missingCount })}</Dot>}
            {s.reading?.nextUnread && !readTarget && (
              <Dot>
                {t("Continue: ch.") + " " + s.reading.nextUnread.number}
                {!s.reading.nextUnread.available && <span className="ml-1.5"><Badge tone="warn">{t("not downloaded")}</Badge></span>}
              </Dot>
            )}
            <ReleaseLine chapters={chapters} status={s.status} />
          </div>
          <div className="col-span-2">
            <button
              type="button"
              aria-expanded={showDetails}
              onClick={() => setShowDetails(!showDetails)}
              className="inline-flex items-center gap-1 text-sm font-medium text-muted hover:text-fg"
            >
              {showDetails ? t("Hide details") : t("Details, tags and links")}
              <ChevronDown className={`size-3.5 transition-transform ${showDetails ? "rotate-180" : ""}`} />
            </button>
            {showDetails && (
              <div className="mt-3 grid gap-x-10 gap-y-5 border-t border-border pt-4 md:grid-cols-2">
                <Facts series={s} manage={manage} />
                {tags.length > 0 && (
                  <div className="flex flex-wrap content-start gap-1.5">
                    {tags.map((g) => (
                      <Link key={g} to={{ pathname: "/", search: `?genre=${encodeURIComponent(g)}` }} title={t("Series with this genre")} className="inline-flex h-7 items-center rounded-full bg-panel-2 px-2.5 text-xs font-medium text-fg/80 hover:text-fg">
                        {genreName(g)}
                      </Link>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
        {s.preview && <RatingPanel series={s} className="hidden w-64 shrink-0 lg:block" />}
      </div>

      {manage && <SourcesPanel series={s} />}
      {s.preview ? (
        <SampleChapters series={s}><ChaptersTable key={String(manage)} seriesId={id} seriesTitle={s.title} manage={manage} nextChapterId={readTarget?.id} editions={s.editions ?? []} /></SampleChapters>
      ) : (
        <ChaptersTable key={String(manage)} seriesId={id} seriesTitle={s.title} manage={manage} nextChapterId={readTarget?.id} editions={s.editions ?? []} />
      )}
      {!s.preview && <SeriesSoundtrack seriesId={id} />}
      <Recommendations seriesId={id} language={s.language} />

      {manage && edit && <EditSeriesModal series={s} onClose={() => setEdit(false)} onMetadata={() => { setEdit(false); setMetadata("match"); }} />}
      {manage && metadata && <MetadataModal series={s} tab={metadata} onClose={() => setMetadata(null)} />}
      {manage && renaming && <RenameModal seriesIds={[id]} onClose={() => setRenaming(false)} />}
      {adds && addingLang && <AddLanguageModal series={s} onClose={() => setAddingLang(false)} />}
      {asksLang && addingLang && <RequestLanguageModal series={s} onClose={() => setAddingLang(false)} />}
      {handlesRequests && !!requestedLang && fulfils > 0 && <AddLanguageModal series={s} initialLang={requestedLang} requestId={fulfils} onClose={closeRequested} />}
      {manage && grouping && (
        <Modal open onClose={() => (setGrouping(false), setGroupTarget(null))} title={t("Group language edition")}>
          <p className="mb-4 text-sm text-muted">{t("Choose the title this edition belongs to. Files, sources, and settings stay separate; reading progress, the cover and the title's info are shared.")}</p>
          <TitleSearch
            autoFocus
            value={groupTarget?.id}
            exclude={(candidate) => candidate.workId === s.workId}
            suggested={(library ?? []).filter((candidate) => candidate.workId !== s.workId && likelySame(s, candidate)).map((candidate) => candidate.id)}
            onPick={setGroupTarget}
          />
          {groupTarget && <p className="mt-3 text-sm">{t("Group with {title}", { title: groupTarget.displayTitle || groupTarget.title })}</p>}
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setGrouping(false)}>{t("Cancel")}</Button>
            <Button variant="primary" loading={groupBusy} disabled={!groupTarget?.workId} onClick={() => setWork(groupTarget?.workId ?? 0)}>{t("Group edition")}</Button>
          </div>
        </Modal>
      )}
      <Confirm
        open={manage && del}
        title={t("Delete series")}
        danger
        confirmLabel={t("Delete")}
        loading={deleting}
        message={
          <>{t("Remove") + " "}<b>{s.title}</b>{" " + t("from mangarr?")}</>
        }
        onConfirm={remove}
        onClose={() => setDel(false)}
      >
        <div className="mt-3">
          <Switch checked={deleteFiles} onChange={setDeleteFiles} label={t("Also move its folder to the recycle bin")} />
        </div>
      </Confirm>
      {manage && <div className="mt-6 text-xs text-muted">
        <Link to={`/activity/history?series=${s.id}`} className="hover:text-fg">{t("View history →")}</Link>
      </div>}
    </>
  );
}

/** titleTags merges a title's genres and tags into one list, without repeats. */
export function titleTags(md: S["SeriesMetadata"]): string[] {
  const seen = new Set<string>();
  return [...(md.genres ?? []), ...(md.tags ?? [])].filter((g) => {
    const key = g.trim().toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** readTargetOf picks what the Read button opens: where you left off, or
 * the first chapter when you haven't started. Nothing when that chapter
 * can't be read (not downloaded and no source). */
function readTargetOf(chapters: Chapter[] | undefined, next?: S["NextChapter"]) {
  if (!chapters) return null;
  if (next) {
    const c = chapters.find((c) => c.id === next.chapterId);
    return c && readable(c) ? { id: c.id, label: t("Continue ch. {number}", { number: c.number }) } : null;
  }
  const byNumber = chapters.filter(readable).sort((a, b) => a.numberSort - b.numberSort);
  // opened but not finished (nothing finished yet, so there's no "next unread")
  const started = byNumber.find((c) => c.readBy.some((r) => !r.completed && r.page > 0));
  if (started) return { id: started.id, label: t("Continue ch. {number}", { number: started.number }) };
  const first = byNumber[0];
  return first ? { id: first.id, label: t("Start reading ch. {number}", { number: first.number }) } : null;
}
