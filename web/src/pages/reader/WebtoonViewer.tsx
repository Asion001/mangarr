import { t as tr, t } from "../../lib/i18n/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { S } from "../../api/client";
import { autoScrollPxPerSecond, type ReaderSettings } from "./settings";
import { keysBusy, tapAction } from "./zones";
import { displayWidth, imageWidth, PageImage, pageUrl, placeholderUrl, useDims, useViewport } from "./page";
import { widen } from "./preload";
import { drawsLate } from "./drawn";
import { chapterQuery } from "./query";
import { PreviewEnd } from "../series/Preview";
import { scrollToTop } from "../../lib/scroll";
import { onFullscreenChange, pageScrolls } from "./fullscreen";

type Chapter = S["ReadChapter"];
type ChapterLink = NonNullable<Chapter["next"]>;

/** scrollBox is what scrolls the strip: the page itself, or the strip's own box. */
function scrollBox(strip: HTMLElement, page: boolean) {
  return page ? (document.scrollingElement as HTMLElement) : strip;
}

const label = (c: { number: string; title?: string }) => `${t("Ch.")} ${c.number}${c.title && c.title !== c.number && !c.title.endsWith(c.number) ? ` · ${c.title}` : ""}`;

/**
 * WebtoonViewer is one long vertical strip that runs on from chapter to
 * chapter, with a divider between them. Pages load well ahead of the
 * screen, and the page at the top third is the current one.
 *
 * Positions on the strip count pages across all its chapters from 1, so
 * they stay put as later chapters are added at the end.
 */
export function WebtoonViewer({
  chapterId,
  settings: s,
  startPage,
  onPage,
  wantBounds,
  onChapter,
  onMenu,
  autoScroll = false,
  onAutoScrollEnd,
  jump,
}: {
  chapterId: number;
  settings: ReaderSettings;
  startPage: number;
  onPage: (chapter: Chapter, page: number) => void;
  wantBounds: boolean;
  onChapter: (dir: "prev" | "next") => void;
  onMenu: () => void;
  /** Scroll down on its own at the speed in the settings. */
  autoScroll?: boolean;
  /** Auto scroll reached the end of the last chapter. */
  onAutoScrollEnd?: () => void;
  /** Filled in with a way to go to a page of the chapter on screen (the slider). */
  jump?: React.RefObject<((page: number) => void) | null>;
}) {
  const vp = useViewport();
  const qc = useQueryClient();
  // the strip starts where it opened and keeps that; the chapter it has
  // moved on to comes back as chapterId, which matters only when the strip
  // opens again (after a switch to paged and back)
  const [startId] = useState(chapterId);
  const first = useQuery(chapterQuery(startId)).data;
  const scroller = useRef<HTMLDivElement>(null);
  const [pageScroll] = useState(pageScrolls);
  const items = useRef<(HTMLDivElement | null)[]>([]);
  const observer = useRef<IntersectionObserver | null>(null);
  const decoder = useRef<IntersectionObserver | null>(null);
  // the chapters after the first, added as the reader gets near them
  const [more, setMore] = useState<Chapter[]>([]);
  const [nextFailed, setNextFailed] = useState(false);
  const chapters = useMemo(() => (first ? [first, ...more] : []), [first, more]);
  const strip = useMemo(() => chapters.flatMap((c) => c.pages.map((p) => ({ chapter: c, page: p.number }))), [chapters]);
  const stripRef = useRef(strip);
  stripRef.current = strip;
  const total = strip.length;
  // pages ahead of the current one to have loaded before they scroll in
  const ahead = 2;
  const [near, setNear] = useState<Set<number>>(() => widen(new Set(), startPage - 1, startPage + ahead, first?.pages.length ?? 0));
  const current = useRef(startPage);
  const spot = useRef<{ k: number; at: number } | null>(null);
  // where the strip itself last scrolled to (opening, holding the spot):
  // that scroll isn't the reader moving
  const own = useRef(NaN);
  const settling = useRef(0);
  // a readable column on wide screens; side padding narrows it further
  const width = Math.min(vp.w, 900) * (1 - (2 * s.padding) / 100);

  // Any page within the screens set to load ahead pulls in the pages after it, so the
  // window keeps sliding ahead of the reader even across pages already
  // loading (a fast fling skips the current-page check below).
  useEffect(() => {
    const root = scroller.current;
    if (!root) return;
    const io = new IntersectionObserver(
      (entries) => {
        setNear((prev) => {
          let next = prev;
          for (const e of entries) {
            const k = Number((e.target as HTMLElement).dataset.pos);
            if (e.isIntersecting) next = widen(next, k, k + ahead, stripRef.current.length);
          }
          return next;
        });
      },
      { root: pageScroll ? null : root, rootMargin: `${s.aheadScreens * 100}% 0px` },
    );
    observer.current = io;
    items.current.forEach((el) => el && io.observe(el));
    return () => {
      io.disconnect();
      observer.current = null;
    };
  }, [ahead, first, s.aheadScreens, pageScroll]);

  // Loading a page doesn't decode it, and Safari starts on that so late that
  // a fast scroll gets there first. There, pages up to four screens ahead are
  // held fully drawn (see drawn.ts). Elsewhere the ones within that are decoded
  // early; only those, as a decoded page takes tens of megabytes.
  const [ready, setReady] = useState<Set<number>>(new Set());
  useEffect(() => {
    const root = scroller.current;
    if (!root) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (drawsLate()) {
          return setReady((prev) => {
            const next = new Set(prev);
            for (const e of entries) next[e.isIntersecting ? "add" : "delete"](Number((e.target as HTMLElement).dataset.pos));
            return next;
          });
        }
        for (const e of entries) {
          if (e.isIntersecting) e.target.querySelector<HTMLImageElement>("img:not([aria-hidden])")?.decode().catch(() => undefined);
        }
      },
      { root: pageScroll ? null : root, rootMargin: "200% 0px 400% 0px" },
    );
    decoder.current = io;
    items.current.forEach((el) => el && io.observe(el));
    return () => {
      io.disconnect();
      decoder.current = null;
    };
  }, [first, pageScroll]);
  const register = useCallback((k: number, el: HTMLDivElement | null) => {
    items.current[k - 1] = el;
    if (!el) return;
    observer.current?.observe(el);
    decoder.current?.observe(el);
  }, []);

  // a chapter added at the end joins the window if it's close enough
  useEffect(() => setNear((prev) => widen(prev, current.current, current.current + ahead, total)), [total, ahead]);

  // Once the last chapter's pages are about to load, fetch the one after it
  // so its first pages are there by the time the reader scrolls past the
  // divider.
  const last = chapters[chapters.length - 1];
  const lastStart = total - (last?.pages.length ?? 0) + 1;
  const wantNext = !!last?.next && (last.pages.length === 0 || [...near].some((k) => k >= lastStart));
  const nextId = last?.next?.id;
  useEffect(() => {
    if (!wantNext || !nextId) return;
    let live = true;
    setNextFailed(false);
    qc.fetchQuery(chapterQuery(nextId))
      .then((c) => live && setMore((cs) => (cs.some((x) => x.id === c.id) ? cs : [...cs, c])))
      .catch(() => live && setNextFailed(true));
    return () => {
      live = false;
    };
  }, [wantNext, nextId, qc]);

  // open at the saved page
  useEffect(() => {
    if (!first) return;
    const el = items.current[startPage - 1];
    const box = scroller.current && scrollBox(scroller.current, pageScroll);
    // the page may still be scrolled from the chapter before
    if (pageScroll && box) box.scrollTop = 0;
    if (el && box && startPage > 1) {
      if (pageScroll) box.scrollTop = el.getBoundingClientRect().top;
      else scrollToTop(el);
      // Opened at a chapter's last page (Previous chapter from the next
      // one's top): its end sits just under the reading line, so that page
      // is the current one rather than the next chapter's start below it.
      const line = (pageScroll ? 0 : box.getBoundingClientRect().top) + box.clientHeight / 3;
      if (startPage === first.pages.length) box.scrollTop += el.getBoundingClientRect().bottom - line - 8;
      // the spot to hold while the pages around it load (see below)
      const r = el.getBoundingClientRect();
      if (r.height > 0) spot.current = { k: startPage, at: (line - r.top) / r.height };
      own.current = box.scrollTop;
    }
    current.current = startPage;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!first]);

  // the page at the top third of the screen is the current one
  useEffect(() => {
    if (!scroller.current) return;
    const root = scrollBox(scroller.current, pageScroll);
    let raf = 0;
    const lineAt = () => (pageScroll ? 0 : root.getBoundingClientRect().top) + root.clientHeight / 3;
    // the page the line is on and how far down it, to come back to
    // (from the last spot outwards: the strip can be hundreds of pages long)
    const measure = () => {
      const line = lineAt();
      const n = stripRef.current.length;
      const from = Math.min(Math.max((spot.current?.k ?? 1) - 1, 0), n - 1);
      for (let d = 0; d < n; d++) {
        for (const i of d ? [from + d, from - d] : [from]) {
          const r = i >= 0 && i < n ? items.current[i]?.getBoundingClientRect() : undefined;
          if (r && r.top <= line && r.bottom > line) return { k: i + 1, at: (line - r.top) / r.height };
        }
        if (from + d >= n - 1 && from - d <= 0) break;
      }
      return null;
    };
    // Leaving full screen, Safari scrolls the page back to where it was when
    // full screen began, a while after it has left (iPad's swipe down closes
    // it that way too). That spot is long gone: the strip may be chapters on
    // by now. For a moment any scroll that isn't a finger's is put back.
    const timers: number[] = [];
    const keep = () => {
      const at = spot.current;
      const r = at && items.current[at.k - 1]?.getBoundingClientRect();
      const by = r ? r.top - (lineAt() - at.at * r.height) : 0;
      // nothing to put back: setting it anyway would stop a fling on iOS
      if (Math.abs(by) < 1) return;
      root.scrollTop += by;
      own.current = root.scrollTop;
    };
    const set = (k: number) => {
      const at = stripRef.current[k - 1];
      if (!at || current.current === k) return;
      current.current = k;
      onPage(at.chapter, at.page);
      setNear((prev) => widen(prev, k - 1, k + ahead, stripRef.current.length));
    };
    const on = () => {
      // The strip's own scroll moves no one. It can fall short of the spot
      // (nothing below to scroll into yet), and that mustn't become the
      // spot, or count the pages under it as read.
      const ours = Math.abs(root.scrollTop - own.current) < 1;
      own.current = NaN;
      if (ours) return;
      // where the reader is, right away: a page loading before the next
      // frame puts the strip back to this spot, not to one a scroll ago
      if (performance.now() >= settling.current) spot.current = measure() ?? spot.current;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        if (performance.now() < settling.current) return keep();
        const at = measure();
        if (at) {
          spot.current = at;
          set(at.k);
        }
        // at the very end, the last page counts as read
        if (root.scrollTop + root.clientHeight >= root.scrollHeight - 2) set(stripRef.current.length);
      });
    };
    const settle = () => {
      spot.current ??= measure();
      settling.current = performance.now() + 1500;
      timers.forEach(clearTimeout);
      timers.length = 0;
      requestAnimationFrame(keep);
      for (const ms of [150, 400, 800, 1200]) timers.push(window.setTimeout(keep, ms));
      timers.push(window.setTimeout(on, 1550));
    };
    const touched = () => {
      settling.current = 0;
    };
    // Pages load taller (or shorter) than the shape they borrowed while
    // waiting. One above the reading spot growing would push the strip on
    // under the reader: Safari doesn't hold the spot as other browsers do,
    // and the reader would land pages, even chapters, further on, which then
    // count as read. Like the browsers' own scroll anchoring, the spot is
    // put back whenever the strip changes height.
    const sizes = new ResizeObserver(() => keep());
    if (scroller.current.firstElementChild) sizes.observe(scroller.current.firstElementChild);
    const target = pageScroll ? window : root;
    target.addEventListener("scroll", on, { passive: true });
    window.addEventListener("pointerdown", touched);
    const stop = onFullscreenChange(settle);
    return () => {
      sizes.disconnect();
      cancelAnimationFrame(raf);
      timers.forEach(clearTimeout);
      target.removeEventListener("scroll", on);
      window.removeEventListener("pointerdown", touched);
      stop();
    };
  }, [onPage, ahead, first, pageScroll]);

  // the slider goes to a page of the chapter on screen
  useEffect(() => {
    if (!jump) return;
    jump.current = (page) => {
      const i = stripRef.current.findIndex((x) => x.chapter.id === chapterId && x.page === page);
      const el = items.current[i];
      const box = scroller.current && scrollBox(scroller.current, pageScroll);
      if (!el || !box) return;
      const top = pageScroll ? 0 : box.getBoundingClientRect().top;
      const third = box.clientHeight / 3;
      const r = el.getBoundingClientRect();
      settling.current = 0;
      own.current = NaN;
      // from its top, or with its end just under the reading line when the
      // page is too short to reach it: then it, not the next, is current
      box.scrollTop += r.height > third + 8 ? r.top - top : r.bottom - top - third - 8;
      // held there while the pages around it load
      const now = el.getBoundingClientRect();
      if (now.height > 0) spot.current = { k: i + 1, at: (top + third - now.top) / now.height };
    };
    return () => {
      jump.current = null;
    };
  }, [jump, chapterId, pageScroll]);

  // Auto scroll moves the strip a little every frame. A finger or the
  // wheel on the strip holds it while you scroll by hand, and it carries
  // on from wherever you left it a moment after you let go.
  const speed = autoScrollPxPerSecond(s.autoScrollSpeed);
  const lastChapterDone = !last?.next;
  const autoEnd = useRef(onAutoScrollEnd);
  autoEnd.current = onAutoScrollEnd;
  useEffect(() => {
    const el = scroller.current;
    if (!autoScroll || !el) return;
    const root = scrollBox(el, pageScroll);
    let raf = 0;
    let prev = 0;
    let at = root.scrollTop;
    let heldUntil = 0;
    let touching = false;
    const hold = () => (heldUntil = performance.now() + 1000);
    const down = () => (touching = true);
    const up = () => {
      touching = false;
      hold();
    };
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const dt = prev ? Math.min(now - prev, 100) / 1000 : 0;
      prev = now;
      // scrolled by hand (or by a tap): carry on from there
      if (Math.abs(root.scrollTop - at) > 2) at = root.scrollTop;
      if (touching || now < heldUntil) return;
      const end = root.scrollHeight - root.clientHeight;
      if (at >= end - 2) {
        // the end of the last chapter; otherwise the next one is on its way
        if (lastChapterDone) autoEnd.current?.();
        return;
      }
      at = Math.min(end, at + speed * dt);
      root.scrollTop = at;
    };
    raf = requestAnimationFrame(frame);
    el.addEventListener("pointerdown", down);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    el.addEventListener("wheel", hold, { passive: true });
    return () => {
      cancelAnimationFrame(raf);
      el.removeEventListener("pointerdown", down);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      el.removeEventListener("wheel", hold);
    };
  }, [autoScroll, speed, lastChapterDone, first, pageScroll]);

  // keys scroll by most of a screen
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (!scroller.current || keysBusy(e)) return;
      const root = scrollBox(scroller.current, pageScroll);
      const step = root.clientHeight * s.tapScroll;
      const nudge = root.clientHeight * 0.3;
      const by: Record<string, number> = { ArrowDown: nudge, ArrowUp: -nudge, PageDown: step, PageUp: -step, " ": e.shiftKey ? -step : step };
      if (e.key === "Home") root.scrollTo({ top: 0 });
      else if (e.key === "End") root.scrollTo({ top: root.scrollHeight });
      else if (by[e.key] !== undefined) root.scrollBy({ top: by[e.key], behavior: "smooth" });
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [s.tapScroll, pageScroll]);

  const onClick = (e: React.MouseEvent) => {
    if ((window.visualViewport?.scale ?? 1) > 1.05) return;
    const a = tapAction(e.clientX / vp.w, e.clientY / vp.h, s);
    const root = scroller.current && scrollBox(scroller.current, pageScroll);
    if (a === "menu" || !root) onMenu();
    // at the very end of the last chapter, a page turn leaves like the paged reader does
    else if (a === "next" && root.scrollTop + root.clientHeight >= root.scrollHeight - 2) onChapter("next");
    else root.scrollBy({ top: (a === "next" ? 1 : -1) * root.clientHeight * s.tapScroll, behavior: "smooth" });
  };

  if (!first) return null;
  let offset = 0;
  return (
    <div ref={scroller} className={pageScroll ? "w-full overflow-x-clip" : "h-full w-full overflow-y-auto overflow-x-hidden"} onClick={onClick} style={{ touchAction: "pan-y pinch-zoom" }}>
      <div className="mx-auto flex flex-col items-center" style={{ width, overflowAnchor: "none" }}>
        {first.prev && (
          <div className="w-full py-6 text-center text-sm text-muted">
            <button type="button" className="rounded-md border border-muted/40 px-3 py-1.5" onClick={(e) => (e.stopPropagation(), onChapter("prev"))}>{t("Previous chapter: ch.") + " "}{first.prev.number}
            </button>
          </div>
        )}
        {chapters.map((c, i) => {
          const start = offset;
          offset += c.pages.length;
          const following = i === chapters.length - 1;
          return (
            <Segment
              key={c.id}
              chapter={c}
              offset={start}
              near={near}
              ready={ready}
              width={width}
              settings={s}
              wantBounds={wantBounds}
              register={register}
              divider={<Divider chapter={c} next={c.next} failed={following && nextFailed} onNext={() => onChapter("next")} />}
            />
          );
        })}
      </div>
    </div>
  );
}

/** Segment is one chapter's pages on the strip, then its divider. */
function Segment({
  chapter,
  offset,
  near,
  ready,
  width,
  settings: s,
  wantBounds,
  register,
  divider,
}: {
  chapter: Chapter;
  offset: number;
  near: Set<number>;
  ready: Set<number>;
  width: number;
  settings: ReaderSettings;
  wantBounds: boolean;
  register: (k: number, el: HTMLDivElement | null) => void;
  divider: React.ReactNode;
}) {
  const { dims, need, natural } = useDims(chapter.id, wantBounds);
  const [previewAspects, setPreviewAspects] = useState<Record<number, number>>({});
  // pages not loaded yet borrow the shape of one that is (webtoon pages
  // share a width), so the strip doesn't jump as they arrive
  const guess = useMemo(() => {
    const d = Object.values(dims)[0];
    return d ? (s.crop ? d.w : d.width) / d.height : 0.7;
  }, [dims, s.crop]);
  const previewNatural = useCallback((page: number, w: number, h: number) => {
    if (!w || !h) return;
    const aspect = w / h;
    setPreviewAspects((current) => current[page] === aspect ? current : { ...current, [page]: aspect });
  }, []);
  const wanted = useMemo(() => chapter.pages.filter((_, i) => near.has(offset + i + 1)).map((p) => p.number), [chapter, near, offset]);
  useEffect(() => need(wanted), [wanted, need]);

  return (
    <>
      {chapter.pages.map((p, i) => {
        const k = offset + i + 1;
        const d = dims[p.number];
        const w = d ? (s.crop ? d.w : d.width) : 0;
        const aspect = d ? w / d.height : previewAspects[p.number] ?? guess;
        // whole pixels: Safari places each page's canvases on their own, and
        // rounding a page's end and the next one's start apart leaves a line
        const h = Math.round(width / aspect);
        return (
          <div
            key={p.number}
            ref={(el) => register(k, el)}
            data-pos={k}
            data-chapter={chapter.id}
            data-page={p.number}
            style={{ width, minHeight: d ? undefined : h, marginBottom: s.gap ? 12 : 0 }}
          >
            {/* eager: the window above already decides what loads, and a
                browser's lazy loading (Safari's especially) would wait
                until the page is almost on screen */}
            {near.has(k) ? (
              <PageImage
                src={pageUrl(chapter.id, p.number, displayWidth(imageWidth(width, d, s.crop, true)))}
                placeholder={placeholderUrl(chapter.id, p.number)}
                dims={d}
                crop={s.crop}
                sidesOnly
                eager
                drawn={ready.has(k)}
                width={width}
                height={h}
                onNatural={(nw, nh) => natural(p.number, nw, nh)}
                onPlaceholderNatural={(nw, nh) => previewNatural(p.number, nw, nh)}
              />
            ) : (
              <div style={{ width, height: h }} />
            )}
          </div>
        );
      })}
      {divider}
    </>
  );
}

/** Divider sits between two chapters on the strip, or after the last one. */
function Divider({ chapter, next, failed, onNext }: { chapter: Chapter; next?: ChapterLink; failed: boolean; onNext: () => void }) {
  const line = <div className="h-px flex-1 bg-muted/30" />;
  return (
    // after the last chapter, room for its link to clear the reader's bottom bar (two rows on a phone)
    <div className="flex w-full items-center gap-3 px-4 py-8 text-fg" data-divider={chapter.id} style={next ? undefined : { paddingBottom: "calc(9rem + env(safe-area-inset-bottom))" }}>
      {line}
      <div className="flex max-w-[75%] flex-col items-center gap-1 text-center">
        {next ? (
          <>
            <div className="text-xs uppercase tracking-wide text-muted">{tr("End of ch.") + " "}{chapter.number}</div>
            <div className="text-sm font-semibold">{label(next)}</div>
            {failed && (
              <button type="button" className="mt-2 rounded-md border border-muted/40 px-3 py-1.5 text-sm" onClick={(e) => (e.stopPropagation(), onNext())}>{t("Open the next chapter")}</button>
            )}
          </>
        ) : (
          <>
            <div className="text-xs uppercase tracking-wide text-muted">{tr("Finished") + " · "}{label(chapter)}</div>
            <div className="text-sm text-muted">{tr("There's no next chapter yet.")}</div>
            <Link
              to={`/series/${chapter.seriesId}`}
              className="mt-2 rounded-md bg-primary px-3 py-2 text-sm font-medium text-white"
              onClick={(e) => e.stopPropagation()}
            >{t("Back to the series")}</Link>
          </>
        )}
        {chapter.preview && <div className="mt-4"><PreviewEnd seriesId={chapter.seriesId} title={chapter.seriesTitle} /></div>}
      </div>
      {line}
    </div>
  );
}
