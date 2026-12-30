import { t } from "../../lib/i18n/core";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, apiUrl, unwrap } from "../../api/client";
import { checkServer, isServerDown, onServerBack, useServerDown } from "../../lib/connection";
import { Spinner } from "../../components/ui";
import { isSaved, pageWidths } from "../../lib/offline/store";
import { useDrawn } from "./drawn";

/** Dims are a page's size and the box inside its borders (source pixels). */
export type Dims = { width: number; height: number; x: number; y: number; w: number; h: number; measured?: boolean };

/** Widths the server keeps copies at. */
export const widths = pageWidths;

/** displayWidth rounds a CSS width (in real pixels) up to a size the server keeps. */
export function displayWidth(cssWidth: number): number {
  const want = Math.round(cssWidth * (window.devicePixelRatio || 1));
  return widths.find((w) => want <= w) ?? 0; // 0: the page as it is
}

/** imageWidth is how wide (CSS px) the whole image is drawn when only a box of
 * it, the cropped part or one half, fills the given width. */
export function imageWidth(cssWidth: number, d: Dims | undefined, crop: boolean, sidesOnly = false, half?: Half) {
  const box = crop || half ? boxOf(d, crop, sidesOnly, half) : null;
  return box && d && box.w > 0 ? (cssWidth * d.width) / box.w : cssWidth;
}

/** Signed page links of the chapters opened, when a CDN may cache images. */
const pageBases = new Map<number, string>();
export function rememberPageBase(chapterId: number, base?: string) {
  if (base) pageBases.set(chapterId, base);
  else pageBases.delete(chapterId);
}

/** pageUrl is a page, optionally at a display size instead of the full scan. */
export const pageUrl = (chapterId: number, n: number, width = 0) => {
  // a chapter saved on this device is read through the links it was saved under
  const base = isSaved(chapterId) ? undefined : pageBases.get(chapterId);
  return apiUrl(base ? `${base}/${n}` : `api/v1/read/chapters/${chapterId}/pages/${n}`, width > 0 ? { w: width } : undefined);
};

/** placeholderUrl is a small copy shown (blurred) until the page arrives. */
export const placeholderUrl = (chapterId: number, n: number) => pageUrl(chapterId, n, 320);

/**
 * useDims keeps page sizes for a chapter: from the server's bounds (when
 * cropping or splitting needs them) or from the loaded image.
 */
export function useDims(chapterId: number, wantBounds: boolean) {
  const [dims, setDims] = useState<Record<number, Dims>>({});
  const asked = useRef(new Set<number>());
  const failed = useRef(new Set<number>());
  const naturalSizes = useRef(new Map<number, { width: number; height: number }>());
  // pages wanted before the chapter's bounds answered; asked for afterwards
  const waiting = useRef<number[]>([]);
  const ready = useRef(false);
  useEffect(() => {
    setDims({});
    asked.current = new Set();
    failed.current = new Set();
    naturalSizes.current = new Map();
    waiting.current = [];
    ready.current = false;
  }, [chapterId]);

  const fallback = useCallback((n: number) => {
    failed.current.add(n);
    const size = naturalSizes.current.get(n);
    if (size) setDims((d) => ({ ...d, [n]: { ...size, x: 0, y: 0, w: size.width, h: size.height, measured: true } }));
  }, []);

  const ask = useCallback(
    (n: number) => {
      if (asked.current.has(n)) return;
      asked.current.add(n);
      unwrap(api.GET("/api/v1/read/chapters/{id}/pages/{n}/bounds", { params: { path: { id: chapterId, n } } }))
        .then((b) => setDims((d) => ({ ...d, [n]: { ...b, measured: true } })))
        .catch(() => fallback(n));
    },
    [chapterId, fallback],
  );

  // one request for the whole chapter, instead of one per page
  useEffect(() => {
    if (!wantBounds) return;
    let live = true;
    unwrap(api.GET("/api/v1/read/chapters/{id}/bounds", { params: { path: { id: chapterId } } }))
      .then((list) => {
        if (!live) return;
        // mark them here, not inside the updater: React runs updaters later,
        // and by then the pages would already have been asked for again
        for (const b of list) asked.current.add(b.number);
        setDims((d) => {
          const next = { ...d };
          // A fast image decode may already have recorded its natural size.
          // Measured server bounds must replace that full-page fallback.
          for (const b of list) next[b.number] = { ...b, measured: true };
          return next;
        });
      })
      .catch(() => undefined)
      .finally(() => {
        if (!live) return;
        ready.current = true;
        for (const n of waiting.current) ask(n); // the server hadn't measured these yet
        waiting.current = [];
      });
    return () => {
      live = false;
    };
  }, [chapterId, wantBounds, ask]);

  /** need asks for the bounds of pages about to be shown. */
  const need = useCallback(
    (pages: number[]) => {
      if (!wantBounds) return;
      for (const n of pages) {
        if (asked.current.has(n)) continue;
        if (!ready.current) {
          if (!waiting.current.includes(n)) waiting.current.push(n);
          continue;
        }
        ask(n);
      }
    },
    [wantBounds, ask],
  );
  /** natural records a loaded image's size and supplies a full-page fallback
   * only when measuring that page failed. */
  const natural = useCallback((n: number, width: number, height: number) => {
    naturalSizes.current.set(n, { width, height });
    setDims((d) => {
      if (d[n]?.measured) return d;
      return { ...d, [n]: { width, height, x: 0, y: 0, w: width, h: height, measured: failed.current.has(n) } };
    });
  }, []);
  return { dims, need, natural };
}

export type Half = "left" | "right";

/** boxOf is the part of a page to show (cropped, or one half). */
export function boxOf(d: Dims | undefined, crop: boolean, sidesOnly: boolean, half?: Half) {
  if (!d) return null;
  let b = crop ? { x: d.x, y: sidesOnly ? 0 : d.y, w: d.w, h: sidesOnly ? d.height : d.h } : { x: 0, y: 0, w: d.width, h: d.height };
  if (half) b = { ...b, w: b.w / 2, x: half === "right" ? b.x + b.w / 2 : b.x };
  return b;
}

/** isWide reports a double page (landscape). */
export const isWide = (d?: Dims) => !!d && d.width > d.height * 1.1;

/** fit sizes a box of aspect (w/h) into the space, by the scale setting. */
export function fit(aspect: number, availW: number, availH: number, scale: string, naturalW?: number) {
  switch (scale) {
    case "width":
      return { w: availW, h: availW / aspect };
    case "height":
      return { w: availH * aspect, h: availH };
    case "original": {
      const w = naturalW ?? availW;
      return { w, h: w / aspect };
    }
    default: {
      const w = Math.min(availW, availH * aspect);
      return { w, h: w / aspect };
    }
  }
}

/** PageImage shows a page, or the box of it, at a given size. */
export function PageImage({
  src,
  dims,
  crop,
  sidesOnly = false,
  half,
  width,
  height,
  onNatural,
  onPlaceholderNatural,
  eager = false,
  drawn = false,
  placeholder,
}: {
  src: string;
  dims?: Dims;
  crop: boolean;
  sidesOnly?: boolean;
  half?: Half;
  width: number;
  height: number;
  onNatural?: (w: number, h: number) => void;
  onPlaceholderNatural?: (w: number, h: number) => void;
  eager?: boolean;
  /** Hold the page fully drawn, ready to scroll in (see drawn.ts). */
  drawn?: boolean;
  /** placeholder is a small copy shown until the page itself is decoded. */
  placeholder?: string;
}) {
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [size, setSize] = useState({ w: 0, h: 0 });
  // after a retry the page fades in over its placeholder instead of popping in
  const [retried, setRetried] = useState(false);
  const box = boxOf(dims, crop, sidesOnly, half);
  const down = useServerDown();
  // drawn as wide as the whole image shows, in real pixels, and no wider than it is
  const drawWidth = drawn && loaded && !failed && size.w ? Math.min(size.w, Math.round((box && dims && crop ? (width * dims.width) / box.w : width) * (window.devicePixelRatio || 1))) : 0;
  const canvases = useDrawn(src, drawWidth, drawWidth && Math.round((drawWidth * size.h) / size.w));
  // A page that didn't come (mangarr restarting, a dropped connection) is
  // asked for again: as soon as the server answers, and a few times on its
  // own; after that the button below is the way.
  const tries = useRef(0);
  useEffect(() => {
    if (!failed) return;
    const again = () => {
      tries.current++;
      setRetried(true);
      setFailed(false);
    };
    const off = onServerBack(again);
    void checkServer();
    const timer = tries.current < 3 ? window.setTimeout(() => !isServerDown() && again(), 2000 * 2 ** tries.current) : undefined;
    return () => {
      off();
      window.clearTimeout(timer);
    };
  }, [failed]);
  const load = (e: React.SyntheticEvent<HTMLImageElement>) => {
    setLoaded(true);
    setSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight });
    tries.current = 0;
    onNatural?.(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight);
  };
  if (failed) {
    // the page's own space, so the strip doesn't move when it arrives
    return (
      <div style={{ width, height, position: "relative", transition: "height 0.3s ease" }} className="flex items-center justify-center text-sm text-muted">
        {placeholder && <img src={placeholder} alt="" aria-hidden draggable={false} className="pointer-events-none absolute inset-0 size-full select-none object-contain opacity-40 blur-sm" onLoad={(e) => onPlaceholderNatural?.(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight)} />}
        {down ? <Spinner className="relative" /> : <button
          type="button"
          className="relative rounded border border-muted/40 bg-black/60 px-3 py-1.5 text-fg"
          onClick={(e) => {
            e.stopPropagation();
            setRetried(true);
            setFailed(false);
          }}
        >{t("Couldn't load this page — retry")}</button>}
      </div>
    );
  }
  const fade = retried ? { opacity: loaded ? 1 : 0, transition: "opacity 0.3s ease" } : undefined;
  const common = { src, alt: "", draggable: false, decoding: "async" as const, loading: eager ? ("eager" as const) : ("lazy" as const), onLoad: load, onError: () => setFailed(true) };
  // Load the image so its natural size is available as an error fallback, but
  // do not show an uncropped frame while the server is still measuring it.
  if ((crop || half) && (!dims || dims.measured === false)) {
    return (
      <div style={{ width, height, position: "relative" }} data-reader-state="measuring-borders">
        <img {...common} style={{ width, height, maxWidth: "none", objectFit: "contain", visibility: "hidden" }} className="select-none" />
      </div>
    );
  }
  // A strip's pages are rounded to whole pixels: "contain" would leave the
  // rounding as a sliver of black above and below the page.
  const objectFit = dims && Math.abs((width * dims.height) / dims.width - height) < 1 ? ("fill" as const) : ("contain" as const);
  const transformed = box && dims && (crop || half) ? {
    position: "absolute" as const,
    maxWidth: "none",
    width: `${(dims.width / box.w) * 100}%`,
    height: `${(dims.height / box.h) * 100}%`,
    left: `${(-box.x / box.w) * 100}%`,
    top: `${(-box.y / box.h) * 100}%`,
  } : undefined;
  // Kept under a page fading in, so nothing flashes between them. On a strip
  // (eager) it stays for good: a loaded page isn't a drawn one. Safari
  // decodes a big page only as it nears the screen, and drops it again once
  // it has left, so without this a fast scroll meets a black gap.
  // Safari fades the blur out at the page's edges, which showed as a dark band
  // between two pages: the same copy, unblurred, lies below it.
  const soft = transformed ?? { inset: 0, width: "100%", height: "100%", objectFit };
  const blur = placeholder && (eager || !loaded || retried) && (
    <>
      <img src={placeholder} alt="" aria-hidden draggable={false} className="pointer-events-none absolute select-none" style={soft} />
      <img
        src={placeholder}
        alt=""
        aria-hidden
        draggable={false}
        className="pointer-events-none absolute select-none blur-sm"
        style={soft}
        onLoad={(e) => onPlaceholderNatural?.(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight)}
      />
    </>
  );
  // Under its canvases the image is left unpainted, or Safari would decode it
  // as well. Opacity, unlike visibility, leaves it there to long press.
  const under = canvases ? { opacity: 0 } : undefined;
  const over = canvases && <Drawn canvases={canvases} style={transformed ?? { position: "absolute", inset: 0 }} />;
  if (!box || !dims || (!crop && !half)) {
    if (!blur) return <img {...common} style={{ width, height, maxWidth: "none", objectFit, ...fade }} className="select-none" />;
    return (
      // clipped: the blur would spill over the edges of the pages around it
      <div style={{ width, height, overflow: "hidden", position: "relative", transition: "height 0.3s ease" }}>
        {blur}
        <img {...common} style={{ width, height, maxWidth: "none", objectFit, position: "relative", ...fade, ...under }} className="select-none" />
        {over}
      </div>
    );
  }
  return (
    <div style={{ width, height, overflow: "hidden", position: "relative", transition: "height 0.3s ease" }}>
      {blur}
      <img
        {...common}
        className="select-none"
        style={{ ...transformed, ...fade, ...under }}
      />
      {over}
    </div>
  );
}

/** Drawn lays a page's canvases over its image. */
function Drawn({ canvases, style }: { canvases: HTMLCanvasElement[]; style: React.CSSProperties }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    el?.replaceChildren(...canvases);
    return () => el?.replaceChildren();
  }, [canvases]);
  return <div ref={box} aria-hidden data-drawn className="pointer-events-none" style={style} />;
}

/** useViewport is the window's size, kept up to date. */
export function useViewport() {
  const [size, setSize] = useState({ w: window.innerWidth, h: window.innerHeight });
  useEffect(() => {
    const on = () => {
      if ((window.visualViewport?.scale ?? 1) > 1.05) return;
      const next = { w: window.innerWidth, h: window.innerHeight };
      setSize((current) => current.w === next.w && current.h === next.h ? current : next);
    };
    window.addEventListener("resize", on);
    // visualViewport resizes on every pinch-zoom frame. Re-fitting the page to
    // that shrinking viewport cancels the visible zoom and makes the gesture
    // rerender the reader continuously; only layout-viewport changes belong here.
    // Its resize still matters once the zoom is back to 1: a rotation made
    // while zoomed in fired no window resize that got through, and the
    // window size hasn't changed on a plain zoom, so nothing rerenders.
    const vv = window.visualViewport;
    vv?.addEventListener("resize", on);
    return () => {
      window.removeEventListener("resize", on);
      vv?.removeEventListener("resize", on);
    };
  }, []);
  return size;
}
