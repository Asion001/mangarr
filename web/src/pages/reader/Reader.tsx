import { t as tr, t } from "../../lib/i18n/core";
import { useDocumentTitle } from "../../lib/documentTitle";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ChevronDown, Download, List, Maximize, Minimize, Minus, MoreHorizontal, Pause, Play, Plus, Settings2, Volume2, VolumeX } from "lucide-react";
import clsx from "clsx";
import { ApiError, apiUrl, basePath, proxyGap, type S } from "../../api/client";
import { fromServer, onServerBack, serverAnswered, serverGone, unreachable } from "../../lib/connection";
import { ErrorBox, Spinner } from "../../components/ui";
import { AUTO_SCROLL_MAX, AUTO_SCROLL_MIN, useReaderSettings } from "./settings";
import { useDims, useViewport, widths, type Half } from "./page";
import { keysBusy } from "./zones";
import { chapterQuery } from "./query";
import { buildViews, indexOf, pageSrc, PagedViewer } from "./PagedViewer";
import { WebtoonViewer } from "./WebtoonViewer";
import { SettingsPanel } from "./SettingsPanel";
import { SoundSheet } from "./SoundSheet";
import { moodName } from "../../lib/soundtrack/moods";
import { useSoundtrack } from "./sound";
import { useSpotifyReturn } from "../../lib/soundtrack/spotify";
import { ChapterPicker } from "./ChapterPicker";
import { ImagePreloader, useImagePreload } from "./preload";
import { useReadingTime } from "./time";
import { useSaveAhead } from "./saveAhead";
import { isSaved, markRead, nearestSaved, offlineReady, saveWidth, savedChapters, saving, useSavedChapters } from "../../lib/offline/store";
import { useReachable } from "../../lib/offline/connection";
import { DeviceIcon } from "../../components/OnDevice";
import { TapZones } from "./TapZones";
import { PageSlider } from "./PageSlider";
import { canFullscreen, needsHomeScreen, pageScrolls, toggleFullscreen as toggleFull, useFullscreen } from "./fullscreen";
import { useToast } from "../../lib/toast";
import { themeColor } from "../../lib/theme";

/** ReaderPage is the full-screen web reader (/read/:id). */
export function ReaderPage() {
  const { id } = useParams();
  // every navigation opens afresh: the webtoon strip moves the address on
  // by itself, so the same id can mean a different chapter than it shows
  const { key } = useLocation();
  const preloader = useMemo(() => new ImagePreloader(), []);
  useEffect(() => () => preloader.clear(), [preloader]);
  return <Reader key={`${id}-${key}`} chapterId={Number(id)} preloader={preloader} />;
}

type Pos = { page: number; half?: Half; edge?: "start" | "end" };
type Chapter = S["ReadChapter"];

// a fingertip's worth of button around every icon
const iconButton = "flex size-11 shrink-0 items-center justify-center rounded-full hover:bg-panel-2";

function Reader({ chapterId, preloader }: { chapterId: number; preloader: ImagePreloader }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [search] = useSearchParams();
  // the chapter on screen: the one opened, until the webtoon strip scrolls
  // on into another. The strip hands that chapter over itself: asking the
  // cache again could find it gone after a while, and the reader would show
  // a spinner and reopen the strip at its top.
  const [active, setActive] = useState<Chapter | null>(null);
  const { data: opened, error } = useQuery(chapterQuery(chapterId));
  const ch = active ?? opened;
  useReadingTime(ch?.id ?? 0);
  const { settings: s, set, saveAsDefault, reset, hasOwn, loading: settingsLoading } = useReaderSettings(ch?.seriesId ?? 0, ch?.readingDirection ?? "");
  const { dims, need, natural } = useDims(ch?.id ?? chapterId, s.crop || s.splitWide || (s.mode === "paged" && s.spread !== "single"));
  const vp = useViewport();
  // whole chapters saved ahead on this device, at about the width pages show at
  // read when needed rather than subscribed to: it changes with every page saved
  const reachable = useReachable();
  useSaveAhead(settingsLoading ? null : ch, s.saveAhead, saveWidth(widths, s.mode === "webtoon" ? vp.w : Math.min(vp.w, vp.h * 0.75)));
  const views = useMemo(() => (ch ? buildViews(ch.pages.length, dims, s, vp.w > vp.h) : []), [ch, dims, s, vp.w, vp.h]);
  const [pos, setPos] = useState<Pos | null>(null);
  const [bars, setBars] = useState(true);
  // Safari paints its status bar and toolbar in the colour of anything fixed
  // to the screen's edge, even moved off screen, so the strip couldn't show
  // under them. The bars float clear of the edges, fade rather than slide
  // away, and leave the page once they're gone.
  const [barsShown, setBarsShown] = useState(true);
  const [panel, setPanel] = useState(false);
  const [pickingChapter, setPickingChapter] = useState(false);
  const [sound, setSound] = useState(false);
  // a panel takes the bars' place, for the same reason
  const overlay = panel || pickingChapter || sound;
  useEffect(() => {
    if (overlay) setBars(false);
  }, [overlay]);
  useEffect(() => {
    if (bars) return setBarsShown(true);
    const timer = window.setTimeout(() => setBarsShown(false), 250);
    return () => window.clearTimeout(timer);
  }, [bars]);
  // a tap on the menu zone closes the settings, or shows and hides the bars
  const onMenu = () => (panel ? setPanel(false) : setBars((b) => !b));
  const full = useFullscreen();
  const toast = useToast();
  const homeScreenHint = () => toast.info(t("iPhone browsers can't go full screen"), t("Tap Share, then Add to Home Screen, and open mangarr from there to read without the browser bars."));
  const jump = useRef<((page: number) => void) | null>(null);
  // webtoon auto scroll: on until paused or the strip runs out; it holds
  // while the settings or the chapter list are open
  const [auto, setAuto] = useState(false);
  const webtoon = s.mode === "webtoon";
  const autoOn = auto && webtoon;
  const autoStarted = useRef(false);
  useEffect(() => {
    if (settingsLoading || !ch || autoStarted.current) return;
    autoStarted.current = true;
    if (s.autoScrollOnOpen && webtoon) setAuto(true);
  }, [settingsLoading, ch, s.autoScrollOnOpen, webtoon]);
  const speedBy = useCallback(
    (d: number) => set({ autoScrollSpeed: Math.min(AUTO_SCROLL_MAX, Math.max(AUTO_SCROLL_MIN, s.autoScrollSpeed + d)) }),
    [set, s.autoScrollSpeed],
  );
  const startAuto = useCallback(() => {
    setAuto((a) => !a);
    setBars(false);
  }, []);

  // where to start: ?page=, else where you left off
  useEffect(() => {
    if (!ch || pos) return;
    const n = ch.pages.length;
    const q = search.get("page");
    let p = 1;
    if (q === "last") p = n;
    else if (q && Number(q) > 0) p = Math.min(Number(q), n);
    else if (ch.progress.page > 0 && !ch.progress.completed) p = Math.min(ch.progress.page, n);
    setPos({ page: Math.max(p, 1) });
  }, [ch, pos, search]);

  const index = !pos ? 1 : pos.edge ? (pos.edge === "start" ? 0 : views.length - 1) : indexOf(views, pos.page, pos.half);
  const view = views[index];
  const setIndex = useCallback(
    (i: number) => {
      const v = views[i];
      if (!v) return;
      if ("edge" in v) setPos((p) => ({ page: p?.page ?? 1, edge: v.edge }));
      else setPos({ page: v.pages[0], half: v.half });
    },
    [views],
  );
  const [webPage, setWebPage] = useState(0);
  const count = ch?.pages.length ?? 0;
  // the page you're on (for progress): the last one on screen
  const page = !ch
    ? 0
    : s.mode === "webtoon"
      ? webPage || pos?.page || 1
      : view && "pages" in view
        ? Math.max(...view.pages)
        : pos?.edge === "end"
          ? count
          : pos?.page ?? 1;

  // music while reading: off until the speaker button turns it on
  const soundtrack = useSoundtrack(ch?.id ?? 0, page, webtoon, ch?.seriesTitle);
  useSpotifyReturn();

  // bounds for the pages around the current one (paged mode)
  useEffect(() => {
    if (!ch || s.mode !== "paged") return;
    const around: number[] = [];
    for (let k = Math.max(1, page - 2); k <= Math.min(count, page + s.preload + 1); k++) around.push(k);
    need(around);
  }, [ch, page, count, s.mode, s.preload, need]);

  // Preload the exact image sizes the viewer will request. Keep an in-flight
  // page when it becomes visible, and cancel pages skipped by a fast jump.
  const imagePreloads = useMemo(() => {
    if (!ch || s.mode !== "paged") return { load: [] as string[], retain: [] as string[] };
    const retain = view && "pages" in view
      ? view.pages.map((p) => pageSrc(ch.id, p, view, dims, s, vp))
      : [];
    const load: string[] = [];
    const seen = new Set(retain);
    for (let i = index + 1; i < views.length && load.length < s.preload; i++) {
      const candidate = views[i];
      if (!("pages" in candidate)) continue;
      for (const p of candidate.pages) {
        const url = pageSrc(ch.id, p, candidate, dims, s, vp);
        if (!seen.has(url)) {
          seen.add(url);
          load.push(url);
        }
        if (load.length >= s.preload) break;
      }
    }
    if (ch.next && page >= count - 2) {
      // the next chapter's first screens as its viewer will lay them out
      // before it knows the page sizes, so it asks for these same images
      const nextViews = buildViews(3, {}, s, vp.w > vp.h);
      for (const v of nextViews) {
        if (!("pages" in v)) continue;
        for (const p of v.pages) if (p <= 2) load.push(pageSrc(ch.next.id, p, v, {}, s, vp));
      }
    }
    return { load, retain };
  }, [ch, s, view, index, views, dims, vp, page, count]);
  useImagePreload(imagePreloads.load, imagePreloads.retain, preloader);

  // Near the end, also have the next chapter's metadata ready.
  useEffect(() => {
    if (ch?.next && s.mode === "paged" && page >= count - 2) void qc.prefetchQuery(chapterQuery(ch.next.id));
  }, [ch, page, count, s.mode, qc]);

  // save progress (debounced; right away when leaving)
  const saved = useRef(0);
  const pending = useRef(0);
  const flush = useCallback(() => {
    const p = pending.current;
    if (!ch || !p || p === saved.current) return;
    saved.current = p;
    void fetch(`${basePath}/api/v1/read/chapters/${ch.id}/progress`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ page: p }),
      keepalive: true,
    }).then((r) => {
      if (!r.ok) throw new ApiError(r.status, r.statusText, proxyGap(r));
      // queued by the service worker while mangarr is away: it sends it later
      if (fromServer(r)) serverAnswered();
      qc.invalidateQueries({ queryKey: ["progress"] });
      qc.invalidateQueries({ queryKey: ["series"] });
    }).catch((e) => {
      // not saved (mangarr restarting): send it again once it's back,
      // unless a later page was saved meanwhile
      if (!unreachable(e)) return;
      serverGone();
      if (saved.current === p) saved.current = 0;
      if (!pending.current) pending.current = p;
    });
  }, [ch, qc]);
  useEffect(() => onServerBack(flush), [flush]);
  // Opened at the last page (Previous chapter, from the next one's start),
  // the chapter isn't read yet: it counts once the reader moves from there.
  const atLast = useRef(search.get("page") === "last");
  useEffect(() => {
    if (!ch || !page || !pos) return;
    if (atLast.current && ch.id === chapterId && page === count) return;
    atLast.current = false;
    pending.current = page;
    if (page === count) {
      markRead(ch.id);
      return flush(); // finished
    }
    const t = window.setTimeout(flush, 1500);
    return () => window.clearTimeout(t);
  }, [ch, chapterId, page, count, pos, flush]);
  useEffect(() => {
    const hide = () => document.visibilityState === "hidden" && flush();
    document.addEventListener("visibilitychange", hide);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      flush();
    };
  }, [flush]);

  // The webtoon strip runs on into the next chapter: once its divider
  // scrolls past, the chapter before is read and the next one takes over
  // the bars, progress and address.
  const onWebPage = useCallback(
    (to: Chapter, n: number) => {
      if (ch && to.id !== ch.id) {
        if (ch.next?.id === to.id) pending.current = ch.pages.length;
        flush();
        pending.current = 0;
        saved.current = 0;
        setActive(to);
        setPos({ page: n });
        window.history.replaceState(window.history.state, "", `${basePath}/read/${to.id}`);
      }
      setWebPage(n);
    },
    [ch, flush],
  );

  // keep the screen on
  useEffect(() => {
    if (!s.keepAwake || !("wakeLock" in navigator)) return;
    let lock: WakeLockSentinel | undefined;
    const get = () => {
      if (document.visibilityState === "visible") navigator.wakeLock.request("screen").then((l) => (lock = l), () => undefined);
    };
    get();
    document.addEventListener("visibilitychange", get);
    return () => {
      document.removeEventListener("visibilitychange", get);
      void lock?.release();
    };
  }, [s.keepAwake]);

  // bars hide on their own after opening
  const autoHide = useRef(0);
  useEffect(() => {
    autoHide.current = window.setTimeout(() => setBars(false), 2500);
    return () => window.clearTimeout(autoHide.current);
  }, [chapterId]);
  // but not from under a finger that's using them
  const keepBars = () => window.clearTimeout(autoHide.current);

  // Like Mihon, show the tap zones for a moment when a chapter opens and
  // when they change; any tap hides them early.
  const [zones, setZones] = useState(false);
  const zonesKey = `${s.tapZones} ${s.invertTaps} ${s.mode} ${s.direction}`;
  useEffect(() => {
    if (settingsLoading || !s.showTapZones || s.tapZones === "off") return setZones(false);
    setZones(true);
    const t = window.setTimeout(() => setZones(false), 3000);
    const hide = () => setZones(false);
    window.addEventListener("pointerdown", hide, { once: true });
    return () => {
      window.clearTimeout(t);
      window.removeEventListener("pointerdown", hide);
    };
  }, [chapterId, zonesKey, s.showTapZones, s.tapZones, settingsLoading]);

  useDocumentTitle(ch ? `${ch.seriesTitle} ch. ${ch.number}` : undefined);

  const goChapter = useCallback(
    (dir: "prev" | "next") => {
      let target = dir === "next" ? ch?.next : ch?.prev;
      if (!ch) return;
      // offline, only saved chapters open: go to the nearest saved one that way
      if (!reachable && target && !isSaved(target.id)) {
        target = nearestSaved(savedChapters(), ch, dir);
        if (!target) {
          toast.info(t("No saved chapter that way"), t("It opens once the server answers again."));
          return;
        }
      }
      if (!target) {
        // past the last chapter's end: back to the series
        if (dir === "next") {
          flush();
          navigate(`/series/${ch.seriesId}`);
        }
        return;
      }
      flush();
      navigate(`/read/${target.id}${dir === "prev" ? "?page=last" : ""}`, { replace: true });
    },
    [ch, flush, navigate, reachable, toast],
  );

  // global keys
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (keysBusy(e)) return;
      if (e.key === "Escape") {
        if (overlay) {
          setPanel(false);
          setPickingChapter(false);
          setSound(false);
        } else if (ch) navigate(`/series/${ch.seriesId}`);
      } else if (e.key === "m") {
        if (!overlay) setBars((b) => !b);
      } else if (e.key === "f") toggleFull();
      else if (e.key === "n" && ch?.next) goChapter("next");
      else if (e.key === "p" && ch?.prev) goChapter("prev");
      else if (webtoon && e.key === "a") setAuto((a) => !a);
      else if (webtoon && (e.key === "+" || e.key === "=")) speedBy(1);
      else if (webtoon && e.key === "-") speedBy(-1);
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [overlay, ch, navigate, goChapter, webtoon, speedBy]);

  const bg = s.background === "white" ? "bg-white" : s.background === "gray" ? "bg-reader-gray" : "bg-black";
  useBrowserChrome(s.background === "white" ? "#ffffff" : s.background === "gray" ? "#3f3f46" : "#000000");
  if (error) {
    return (
      <div className="flex h-dvh flex-col items-center justify-center gap-4 bg-black p-6 text-fg">
        <ErrorBox error={error} />
        <button type="button" className="text-sm text-accent-2 hover:underline" onClick={() => navigate(-1)}>{t("Go back")}</button>
      </div>
    );
  }
  if (!ch || !pos || settingsLoading) {
    return (
      <div className="flex h-dvh items-center justify-center bg-black text-muted">
        <Spinner />
      </div>
    );
  }
  const pageViews = views.filter((v) => "pages" in v).length;
  const sliderIndex = Math.min(Math.max(index, 1), pageViews);
  const cues = (soundtrack.resolved?.pages ?? []).map((cue) => ({ page: cue.page, color: cue.sound?.mood?.color ?? "#9aa2b1", name: cue.sound?.mood ? moodName(cue.sound.mood) : undefined }));
  const bar = clsx(
    "fixed z-20 mx-auto max-w-4xl rounded-3xl border border-border bg-bg/95 text-fg shadow-2xl backdrop-blur transition-opacity duration-200",
    bars ? "opacity-100" : "pointer-events-none opacity-0",
    !barsShown && "hidden",
  );
  const barSides = { left: "max(0.75rem, env(safe-area-inset-left))", right: "max(0.75rem, env(safe-area-inset-right))" };

  return (
    <div className={clsx("select-none", s.mode === "webtoon" && pageScrolls() ? "relative min-h-full" : "fixed inset-0 overflow-hidden", bg)}>
      {s.mode === "webtoon" ? (
        <WebtoonViewer
          chapterId={ch.id}
          settings={s}
          startPage={pos.page}
          onPage={onWebPage}
          wantBounds={s.crop || s.splitWide}
          onChapter={goChapter}
          onMenu={onMenu}
          autoScroll={autoOn && !panel && !pickingChapter}
          onAutoScrollEnd={() => setAuto(false)}
          jump={jump}
        />
      ) : (
        <PagedViewer
          chapter={ch}
          settings={s}
          views={views}
          index={index}
          setIndex={setIndex}
          dims={dims}
          natural={natural}
          onChapter={goChapter}
          onMenu={onMenu}
        />
      )}

      {zones && <TapZones s={s} />}

      {/* top bar */}
      <div
        data-reader-bar="top"
        className={clsx(bar, "flex items-center gap-0.5 px-1.5 py-1.5")}
        style={{ ...barSides, top: "max(0.75rem, var(--safe-top))" }}
        onPointerDown={keepBars}
      >
        <Link to={`/series/${ch.seriesId}`} className={iconButton} aria-label={t("Back to the series")}>
          <ArrowLeft className="size-5" />
        </Link>
        {/* the title opens the chapter picker too: it's where the eye goes for "which chapter" */}
        <button type="button" className="min-h-11 min-w-0 flex-1 rounded-xl px-1.5 text-left hover:bg-panel-2" onClick={() => setPickingChapter(true)} aria-label={t("Choose chapter")}>
          <div className="truncate text-[15px] font-semibold">{ch.seriesTitle}</div>
          <div className="flex items-center gap-1 text-[13px] text-muted">
            <span className="truncate">{t("Ch.") + " "}{ch.number}
              {ch.title && ch.title !== ch.number && !ch.title.endsWith(ch.number) ? ` · ${ch.title}` : ""}
              {!ch.downloaded && tr(" · streamed")}
            </span>
            <ChevronDown className="size-3 shrink-0" aria-hidden="true" />
          </div>
        </button>
        <button
          type="button"
          className={clsx(iconButton, soundtrack.on && "bg-accent/15 text-accent-2")}
          onClick={() => setSound(true)}
          aria-label={t("Soundtrack")}
          aria-pressed={soundtrack.on}
        >
          {soundtrack.on ? <Volume2 className="size-5" /> : <VolumeX className="size-5" />}
        </button>
        {/* on a phone these three go in the "more" menu, so the title keeps room */}
        <span className="hidden sm:contents">
          <SavedHere chapterId={ch.id} />
          {ch.canDownload && (
            <a href={apiUrl(`api/v1/read/chapters/${ch.id}/file`)} download className={iconButton} aria-label={t("Download the chapter")}>
              <Download className="size-5" />
            </a>
          )}
        </span>
        <button type="button" className={clsx(iconButton, "max-sm:hidden")} onClick={() => setPickingChapter(true)} aria-label={t("Choose chapter")}>
          <List className="size-5" />
        </button>
        {needsHomeScreen() && (
          <button type="button" className={clsx(iconButton, "max-sm:hidden")} onClick={homeScreenHint} aria-label={t("Full screen")}>
            <Maximize className="size-5" />
          </button>
        )}
        {canFullscreen() && (
          <button type="button" className={clsx(iconButton, "max-sm:hidden")} onClick={toggleFull} aria-label={t("Full screen")}>
            {full ? <Minimize className="size-5" /> : <Maximize className="size-5" />}
          </button>
        )}
        <button type="button" className={iconButton} onClick={() => setPanel((p) => !p)} aria-label={t("Reader settings")}>
          <Settings2 className="size-5" />
        </button>
        <MoreMenu
          chapterId={ch.id}
          downloadUrl={ch.canDownload ? apiUrl(`api/v1/read/chapters/${ch.id}/file`) : ""}
          fullscreen={canFullscreen() ? { on: full, toggle: toggleFull } : needsHomeScreen() ? { on: false, toggle: homeScreenHint } : null}
        />
      </div>

      {/* bottom bar: on a phone the slider has a row of its own */}
      <div
        data-reader-bar="bottom"
        className={clsx(bar, "flex flex-wrap items-center justify-between gap-x-3 px-3.5 py-1.5")}
        style={{ ...barSides, bottom: "max(0.75rem, env(safe-area-inset-bottom))" }}
        onPointerDown={keepBars}
      >
        {!reachable && offlineReady() && <OfflinePill ch={ch} />}
        <div className="flex w-full items-center gap-3 sm:order-2 sm:w-auto sm:flex-1">
          {webtoon ? (
            <PageSlider
              key={ch.id}
              value={page}
              max={count}
              page={page}
              count={count}
              cues={cues}
              settle
              onChange={(n) => {
                setWebPage(n);
                jump.current?.(n);
              }}
            />
          ) : (
            <PageSlider value={sliderIndex} max={pageViews} page={page} count={count} rtl={s.direction === "rtl"} cues={cues} onChange={setIndex} />
          )}
        </div>
        <ChapterButton to={ch.prev} name={t("Previous chapter")} onClick={() => goChapter("prev")} className="sm:order-1" />
        {webtoon && (
          <div className="flex items-center gap-1 sm:order-3">
            <button
              type="button"
              className={clsx("flex h-11 items-center gap-2 rounded-full px-4 text-sm font-semibold", autoOn ? "border border-accent text-accent-2" : "bg-primary text-white hover:bg-primary-hover")}
              onClick={startAuto}
              aria-label={autoOn ? t("Pause auto scroll") : t("Start auto scroll")}
            >
              {autoOn ? <Pause className="size-4" fill="currentColor" /> : <Play className="size-4" fill="currentColor" />}
              {t("Auto scroll")}
            </button>
            {/* on a phone the speed is on the pill that shows while it scrolls */}
            <AutoSpeed speed={s.autoScrollSpeed} by={speedBy} className="hidden sm:flex" />
          </div>
        )}
        <ChapterButton to={ch.next} name={t("Next chapter")} onClick={() => goChapter("next")} className="sm:order-4" />
      </div>

      {/* nothing small peeks out from behind an open panel */}
      {!bars && !overlay && autoOn && (
        <div
          className="fixed bottom-2 left-1/2 z-10 flex h-11 -translate-x-1/2 items-center gap-0.5 whitespace-nowrap rounded-full bg-black/70 pl-1 pr-3 text-fg"
          style={{ marginBottom: "env(safe-area-inset-bottom)" }}
          role="group"
          aria-label={t("Auto scroll")}
          onClick={(e) => e.stopPropagation()}
          onPointerUp={(e) => e.stopPropagation()}
        >
          <button type="button" className="flex size-11 items-center justify-center rounded-full text-accent-2 hover:bg-white/10" onClick={() => setAuto(false)} aria-label={t("Pause auto scroll")}>
            <Pause className="size-[18px]" fill="currentColor" />
          </button>
          <AutoSpeed speed={s.autoScrollSpeed} by={speedBy} />
          {s.showPageNumber && (
            <>
              <span className="mx-2 h-[18px] w-px bg-fg/25" />
              <span className="text-xs tabular-nums">
                {page} / {count}
              </span>
            </>
          )}
        </div>
      )}

      {!bars && !overlay && !autoOn && s.showPageNumber && (
        <div className="pointer-events-none fixed bottom-2 left-1/2 z-10 -translate-x-1/2 rounded-full bg-black/60 px-2.5 py-0.5 text-xs tabular-nums text-fg" style={{ marginBottom: "env(safe-area-inset-bottom)" }}>
          {page} / {count}
        </div>
      )}

      {!bars && !overlay && !full && s.quickFullscreen && canFullscreen() && (
        <button
          type="button"
          className="fixed bottom-2 right-2 z-10 rounded-full bg-black/50 p-2 text-fg/80 hover:bg-black/70 hover:text-fg"
          style={{ marginBottom: "env(safe-area-inset-bottom)", marginRight: "env(safe-area-inset-right)" }}
          onClick={(e) => {
            e.stopPropagation();
            toggleFull();
          }}
          onPointerUp={(e) => e.stopPropagation()}
          aria-label={t("Full screen")}
        >
          <Maximize className="size-4" />
        </button>
      )}

      {sound && (
        <SoundSheet
          s={soundtrack}
          onClose={() => setSound(false)}
          here={{ seriesId: ch.seriesId, chapter: ch.numberSort ?? (parseFloat(ch.number) || 0), page, pageCount: count }}
        />
      )}
      {panel && <SettingsPanel s={s} set={set} onClose={() => setPanel(false)} hasOwn={hasOwn} saveAsDefault={saveAsDefault} reset={reset} />}
      {pickingChapter && (
        <ChapterPicker
          seriesId={ch.seriesId}
          currentId={ch.id}
          onClose={() => setPickingChapter(false)}
          onPick={(id) => {
            flush();
            setPickingChapter(false);
            navigate(`/read/${id}`, { replace: true });
          }}
        />
      )}
    </div>
  );
}

/**
 * useBrowserChrome paints the page behind the reader, and the browser's own
 * bars, in the reader's background while it's open: on a phone the status bar
 * and the toolbar around the pages turn black instead of the app's color.
 * Safari takes the page's color, other browsers the theme color. It also stops
 * a pull down at the top of the strip from reloading the page.
 */
function useBrowserChrome(color: string) {
  useEffect(() => {
    const root = document.documentElement;
    const meta = document.querySelector('meta[name="theme-color"]');
    root.style.backgroundColor = document.body.style.backgroundColor = color;
    root.style.overscrollBehaviorY = "none";
    meta?.setAttribute("content", color);
    return () => {
      root.style.backgroundColor = document.body.style.backgroundColor = "";
      root.style.overscrollBehaviorY = "";
      // the app's colour now: the theme may have followed the system while reading
      meta?.setAttribute("content", themeColor(root.classList.contains("light") ? "light" : "dark"));
    };
  }, [color]);
}

/** ChapterButton goes to the chapter before or after, by its number. It keeps its place when there is none. */
function ChapterButton({ to, name, onClick, className }: { to?: { number: string }; name: string; onClick: () => void; className?: string }) {
  if (!to) return <span className={clsx("w-11", className)} />;
  const text = `${t("Ch.")} ${to.number}`;
  return (
    <button type="button" className={clsx("h-11 min-w-11 whitespace-nowrap rounded-full px-2 text-sm font-medium hover:bg-panel-2", className)} onClick={onClick} aria-label={`${text}, ${name}`}>
      {text}
    </button>
  );
}

/** AutoSpeed is the auto scroll speed with a button either side. */
function AutoSpeed({ speed, by, className }: { speed: number; by: (d: number) => void; className?: string }) {
  return (
    <div className={clsx("items-center", className ?? "flex")}>
      <button type="button" className="flex size-11 items-center justify-center rounded-full hover:bg-white/10 disabled:opacity-30" disabled={speed <= AUTO_SCROLL_MIN} onClick={() => by(-1)} aria-label={t("Slower")}>
        <Minus className="size-4" />
      </button>
      <span className="min-w-4 text-center text-sm tabular-nums" aria-label={t("Auto scroll speed")}>{speed}</span>
      <button type="button" className="flex size-11 items-center justify-center rounded-full hover:bg-white/10 disabled:opacity-30" disabled={speed >= AUTO_SCROLL_MAX} onClick={() => by(1)} aria-label={t("Faster")}>
        <Plus className="size-4" />
      </button>
    </div>
  );
}

/** SavedHere is the top bar's phone icon: this chapter saved on the device, or saving. */
/**
 * MoreMenu holds, on a phone, what the top bar has no room for: the
 * chapter saved on this device, download and full screen.
 */
function MoreMenu({ chapterId, downloadUrl, fullscreen }: { chapterId: number; downloadUrl: string; fullscreen: { on: boolean; toggle: () => void } | null }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const saved = useSavedChapters()[chapterId];
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  if (!saved && !downloadUrl && !fullscreen) return null;
  const item = "flex min-h-11 w-full items-center gap-3 whitespace-nowrap rounded-md px-3 text-left text-sm text-fg hover:bg-border";
  return (
    <div ref={ref} className="relative sm:hidden">
      <button type="button" className={iconButton} onClick={() => setOpen(!open)} aria-haspopup="menu" aria-expanded={open} aria-label={t("More")}>
        <MoreHorizontal className="size-5" />
      </button>
      {open && (
        <div role="menu" className="absolute right-0 z-30 mt-1 min-w-56 rounded-lg border border-border bg-panel-2 p-1 shadow-xl" onClick={() => setOpen(false)}>
          {saved && (
            <Link role="menuitem" to="/on-device" className={item}>
              <DeviceIcon chapter={saved} className="size-5" />
              {saving(saved) ? t("Saving on this device…") : t("Saved on this device")}
            </Link>
          )}
          {downloadUrl && (
            <a role="menuitem" href={downloadUrl} download className={item}>
              <Download className="size-5" />
              {t("Download the chapter")}
            </a>
          )}
          {fullscreen && (
            <button role="menuitem" type="button" className={item} onClick={fullscreen.toggle}>
              {fullscreen.on ? <Minimize className="size-5" /> : <Maximize className="size-5" />}
              {fullscreen.on ? t("Leave full screen") : t("Full screen")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function SavedHere({ chapterId }: { chapterId: number }) {
  const c = useSavedChapters()[chapterId];
  if (!c) return null;
  return (
    <Link to="/on-device" className={iconButton} aria-label={saving(c) ? t("Saving on this device…") : t("Saved on this device")}>
      <DeviceIcon chapter={c} className="size-5" />
    </Link>
  );
}

/** OfflinePill says, while the server doesn't answer, how far the saved chapters go. */
function OfflinePill({ ch }: { ch: Chapter }) {
  const ahead = Object.values(useSavedChapters()).filter((c) => c.seriesId === ch.seriesId && Number(c.number) > Number(ch.number) && !saving(c)).length;
  return (
    <div role="status" className="pointer-events-none absolute bottom-full left-1/2 mb-2 flex -translate-x-1/2 items-center gap-1.5 whitespace-nowrap rounded-full border border-border bg-panel/90 px-3 py-1.5 text-xs text-fg">
      <span className="size-2 rounded-full bg-warn" />
      {t("Offline · {count} chapters ahead saved", { count: ahead })}
    </div>
  );
}
