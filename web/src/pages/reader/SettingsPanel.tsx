import { t } from "../../lib/i18n/core";
import { useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight, X } from "lucide-react";
import clsx from "clsx";
import { AUTO_SCROLL_MAX, AUTO_SCROLL_MIN, type ReaderSettings } from "./settings";
import { canFullscreen } from "./fullscreen";
import { ZonePicture, zoneColour } from "./TapZones";

const chip = (on: boolean) => clsx("min-h-11 rounded-[10px] border px-3 text-sm font-medium", on ? "border-accent bg-accent/20 text-accent-2" : "border-border bg-panel-2 text-fg hover:border-muted/60");

function Choice<T extends string>({ value, options, onChange, grid }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; grid?: boolean }) {
  return (
    <div className={grid ? "grid grid-cols-2 gap-2" : "flex flex-wrap gap-2"}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={value === o.value} onClick={() => onChange(o.value)} className={clsx(chip(value === o.value), !grid && "flex-1 whitespace-nowrap")}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

function Row({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={clsx("flex flex-col gap-1.5", className)}>
      <div className="text-[13px] text-muted">{label}</div>
      {children}
    </div>
  );
}

function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={checked} onClick={() => onChange(!checked)} className="flex min-h-11 w-full items-center justify-between gap-4 text-left text-[15px]">
      {label}
      <span className={clsx("relative h-7 w-[46px] shrink-0 rounded-full transition-colors", checked ? "bg-primary" : "bg-border")}>
        <span className={clsx("absolute top-[3px] size-[22px] rounded-full bg-white transition-all", checked ? "left-[21px]" : "left-[3px]")} />
      </span>
    </button>
  );
}

function Range({ label, value, shown, min, max, step = 1, onChange }: { label: string; value: number; shown: string; min: number; max: number; step?: number; onChange: (n: number) => void }) {
  return (
    <label className="flex min-h-11 items-center gap-4 text-[15px]">
      <span className="shrink-0">{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} className="h-11 min-w-0 flex-1 accent-accent" />
      <span className="w-9 text-right text-[13px] tabular-nums text-fg/80">{shown}</span>
    </label>
  );
}

/** Group folds away settings that are rarely changed, with what they're set to under the name. */
function Group({ title, about, children }: { title: string; about: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="border-t border-border">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex min-h-14 w-full items-center gap-3 py-1.5 text-left">
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] font-medium">{title}</span>
          <span className="block text-[13px] text-muted">{about}</span>
        </span>
        <ChevronDown className={clsx("size-5 shrink-0 transition-transform", open && "rotate-180")} aria-hidden="true" />
      </button>
      {open && <div className="flex flex-col gap-4 pb-4 pt-1">{children}</div>}
    </div>
  );
}

function Shortcuts({ paged }: { paged: boolean }) {
  const keys: [string, string][] = [
    ...(paged ? ([["← →", t("Turn the page")]] as [string, string][]) : ([["↑ ↓", t("Scroll a little")]] as [string, string][])),
    [t("Space bar"), paged ? t("Next page") : t("Scroll on")],
    ["Home  End", t("Start and end of the chapter")],
    ["N  P", t("Next and previous chapter")],
    ["M", t("Show or hide the bars")],
    ["F", t("Full screen")],
    ...(paged ? [] : ([["A", t("Start or pause auto scroll")], ["+  −", t("Auto scroll speed")]] as [string, string][])),
    ["Esc", t("Close a panel, or leave the reader")],
  ];
  return (
    // a phone has no keys to press
    <Row label={t("Keyboard shortcuts")} className="max-sm:hidden">
      <dl className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-1.5 text-sm">
        {keys.map(([key, does]) => (
          <div key={key} className="contents">
            <dt className="whitespace-pre font-mono text-[13px] text-muted">{key}</dt>
            <dd>{does}</dd>
          </div>
        ))}
      </dl>
    </Row>
  );
}

/**
 * SettingsPanel edits the reader settings (kept for this series on this device).
 * On a phone it opens at half height with the few settings changed most, so the
 * page stays in view; "All settings" shows the rest.
 */
export function SettingsPanel({
  s,
  set,
  onClose,
  hasOwn,
  saveAsDefault,
  reset,
}: {
  s: ReaderSettings;
  set: (p: Partial<ReaderSettings>) => void;
  onClose: () => void;
  hasOwn: boolean;
  saveAsDefault: () => void;
  reset: () => void;
}) {
  const [all, setAll] = useState(false);
  const paged = s.mode === "paged";
  const more = all ? "" : "max-sm:hidden";
  const canSave = "serviceWorker" in navigator;
  const backgrounds = [
    { value: "black" as const, label: t("Black") },
    { value: "gray" as const, label: t("Gray") },
    { value: "white" as const, label: t("White") },
  ];
  const saves = (n: number) => (n === 0 ? t("Off") : n === 1 ? t("1 chapter") : t("{count} chapters", { count: n }));
  const zones: { value: ReaderSettings["tapZones"]; label: string }[] = [
    { value: "auto", label: t("Automatic") },
    { value: "lshape", label: t("Menu in the middle") },
    { value: "kindle", label: t("Menu on top") },
    { value: "edge", label: t("Edges") },
    { value: "leftright", label: t("Left and right") },
    { value: "off", label: t("Menu only") },
  ];
  return (
    // Clear of the screen's edges: Safari paints solid bars behind the clock and
    // its address bar when something fixed touches them (see Shade).
    <div
      role="dialog"
      aria-label={t("Reader settings")}
      data-reader-panel
      className={clsx(
        "fixed z-30 flex flex-col gap-3 overflow-y-auto overscroll-contain rounded-3xl border border-border bg-bg/95 px-4 pb-3 pt-2 text-fg shadow-2xl backdrop-blur",
        "max-sm:inset-x-3 max-sm:bottom-[max(0.75rem,env(safe-area-inset-bottom))] max-sm:max-h-[80dvh]",
        "sm:right-[max(1rem,env(safe-area-inset-right))] sm:top-[max(1rem,var(--safe-top))] sm:max-h-[calc(100dvh-2rem-var(--safe-top))] sm:w-[380px]",
      )}
      onClick={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
    >
      <div className="flex items-center">
        <h2 className="flex-1 text-[17px] font-semibold">{t("Reader settings")}</h2>
        <button type="button" className="-mr-2 flex size-11 items-center justify-center rounded-full hover:bg-panel-2" onClick={onClose} aria-label={t("Close")}>
          <X className="size-5" />
        </button>
      </div>
      <Row label={t("Reading mode")}>
        <Choice
          grid
          value={paged ? s.direction : "webtoon"}
          options={[
            { value: "webtoon", label: t("Long strip") },
            { value: "rtl", label: t("Right to left") },
            { value: "ltr", label: t("Left to right") },
            { value: "vertical", label: t("Top to bottom") },
          ]}
          onChange={(v) => set(v === "webtoon" ? { mode: "webtoon" } : { mode: "paged", direction: v })}
        />
      </Row>
      {paged ? (
        <Row label={t("Page size")}>
          <Choice
            value={s.scale}
            options={[
              { value: "screen", label: t("Screen") },
              { value: "width", label: t("Width") },
              { value: "height", label: t("Height") },
              { value: "original", label: t("Original") },
            ]}
            onChange={(scale) => set({ scale })}
          />
        </Row>
      ) : (
        <Range label={t("Side padding")} value={s.padding} shown={`${s.padding}%`} min={0} max={30} step={5} onChange={(padding) => set({ padding })} />
      )}
      {paged && s.direction !== "vertical" && (
        <Row label={t("Pages side by side")} className={more}>
          <Choice
            value={s.spread}
            options={[
              { value: "single", label: t("One") },
              { value: "double", label: t("Two") },
              { value: "auto", label: t("Automatic") },
            ]}
            onChange={(spread) => set({ spread })}
          />
          {s.spread === "auto" && <p className="text-[13px] text-muted">{t("Two pages when the screen is wider than it is tall.")}</p>}
          {s.spread !== "single" && <Toggle checked={s.coverAlone} onChange={(coverAlone) => set({ coverAlone })} label={t("First page alone (cover)")} />}
          {s.spread === "single" && <Toggle checked={s.splitWide} onChange={(splitWide) => set({ splitWide })} label={t("Split double pages")} />}
        </Row>
      )}
      <Toggle checked={s.crop} onChange={(crop) => set({ crop })} label={paged ? t("Crop borders") : t("Crop side borders")} />
      {!paged && (
        <div className={more}>
          <Toggle checked={s.gap} onChange={(gap) => set({ gap })} label={t("Gap between pages")} />
        </div>
      )}
      {!all && (
        <button type="button" onClick={() => setAll(true)} className="flex min-h-12 items-center border-t border-border text-left text-[15px] font-medium sm:hidden">
          <span className="flex-1">{t("All settings")}</span>
          <ChevronRight className="size-5" aria-hidden="true" />
        </button>
      )}

      <div className={clsx("flex flex-col", more)}>
        {!paged && (
          <Group title={t("Auto scroll")} about={t("Speed {speed}", { speed: s.autoScrollSpeed }) + (s.autoScrollOnOpen ? " · " + t("starts by itself") : "")}>
            <Range label={t("Speed")} value={s.autoScrollSpeed} shown={String(s.autoScrollSpeed)} min={AUTO_SCROLL_MIN} max={AUTO_SCROLL_MAX} onChange={(autoScrollSpeed) => set({ autoScrollSpeed })} />
            <Toggle checked={s.autoScrollOnOpen} onChange={(autoScrollOnOpen) => set({ autoScrollOnOpen })} label={t("Start scrolling when a chapter opens")} />
            <p className="text-[13px] text-muted">{t("Start and pause it from the bottom bar, or with the A key. Touching the page holds it while you scroll by hand.")}</p>
          </Group>
        )}
        <Group title={t("Taps and keys")} about={t("Tap zones, keyboard shortcuts")}>
          <Row label={t("Tap zones")}>
            <div className="grid grid-cols-3 gap-2">
              {zones.map((z) => (
                <button key={z.value} type="button" aria-pressed={s.tapZones === z.value} onClick={() => set({ tapZones: z.value })} className={clsx(chip(s.tapZones === z.value), "flex flex-col items-center gap-1.5 px-1! py-2 text-[13px]! leading-tight")}>
                  <ZonePicture s={{ ...s, tapZones: z.value }} className="h-14 w-9 shrink-0 overflow-hidden rounded-md bg-bg" />
                  {z.label}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-muted">
              {([["prev", t("Previous")], ["next", t("Next")], ["menu", t("Menu")]] as const).map(([a, name]) => (
                <span key={a} className="flex items-center gap-1.5">
                  <svg className="size-3 rounded-sm" viewBox="0 0 1 1" aria-hidden="true"><rect width="1" height="1" className={zoneColour[a]} /></svg>
                  {name}
                </span>
              ))}
            </div>
            {s.tapZones !== "off" && <Toggle checked={s.invertTaps} onChange={(invertTaps) => set({ invertTaps })} label={t("Swap previous and next")} />}
            {s.tapZones !== "off" && <Toggle checked={s.showTapZones} onChange={(showTapZones) => set({ showTapZones })} label={t("Show tap zones when opening a chapter")} />}
          </Row>
          {!paged && (
            <Row label={t("A tap or Page Down scrolls")}>
              <Choice
                value={String(s.tapScroll)}
                options={[
                  { value: "0.5", label: t("Half a screen") },
                  { value: "0.85", label: t("Most of a screen") },
                  { value: "1", label: t("A full screen") },
                ]}
                onChange={(v) => set({ tapScroll: Number(v) })}
              />
            </Row>
          )}
          <Shortcuts paged={paged} />
        </Group>
        <Group
          title={t("Loading and offline")}
          about={[
            t("Ahead: {amount}", { amount: paged ? t("{count} pages", { count: s.preload }) : t("{count} screens", { count: s.aheadScreens }) }),
            ...(canSave ? [t("Saved: {amount}", { amount: saves(s.saveAhead) })] : []),
          ].join(" · ")}
        >
          {paged ? (
            <Row label={t("Load ahead")}>
              <Choice value={String(s.preload)} options={[2, 4, 8].map((n) => ({ value: String(n), label: t("{count} pages", { count: n }) }))} onChange={(v) => set({ preload: Number(v) })} />
            </Row>
          ) : (
            <Row label={t("Load ahead")}>
              <Choice value={String(s.aheadScreens)} options={[2, 5, 10].map((n) => ({ value: String(n), label: t("{count} screens", { count: n }) }))} onChange={(v) => set({ aheadScreens: Number(v) })} />
              <p className="text-[13px] text-muted">{t("Further ahead uses more data but keeps up with fast scrolling.")}</p>
            </Row>
          )}
          {canSave && (
            <Row label={t("Save ahead on this device")}>
              <Choice grid value={String(s.saveAhead)} options={[0, 1, 3, 5].map((n) => ({ value: String(n), label: saves(n) }))} onChange={(v) => set({ saveAhead: Number(v) })} />
              <p className="text-[13px] text-muted">{t("The chapter you're on and the next ones are saved in full, so reading carries on when the server restarts or the network drops. They're removed after you've read them.")}</p>
            </Row>
          )}
        </Group>
        <Group title={t("Screen")} about={t("Background, page number, stay awake")}>
          <Row label={t("Background")}>
            <Choice value={s.background} options={backgrounds} onChange={(background) => set({ background })} />
          </Row>
          <div className="flex flex-col">
            <Toggle checked={s.keepAwake} onChange={(keepAwake) => set({ keepAwake })} label={t("Keep the screen on")} />
            <Toggle checked={s.showPageNumber} onChange={(showPageNumber) => set({ showPageNumber })} label={t("Show the page number")} />
            {canFullscreen() && <Toggle checked={s.quickFullscreen} onChange={(quickFullscreen) => set({ quickFullscreen })} label={t("Quick full screen button")} />}
          </div>
        </Group>
        <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
          <p className="min-w-32 flex-1 text-[13px] text-muted">{t("Kept for this title on this device")}</p>
          {hasOwn && <button type="button" className={chip(false)} onClick={reset}>{t("Back to my defaults")}</button>}
          <button type="button" className={chip(false)} onClick={saveAsDefault}>{t("Use for all titles")}</button>
        </div>
      </div>
    </div>
  );
}
