import { useEffect, useRef, useState } from "react";
import { t } from "../../lib/i18n/core";

/** Cue is where a soundtrack mood starts: a tick on the slider in its colour. */
export type Cue = { page: number; color: string; name?: string };

/**
 * PageSlider shows how far into the chapter you are and goes to another page.
 * With `settle` it goes there once the thumb rests, so sliding across a long
 * strip doesn't load every page on the way; the number follows the thumb.
 */
export function PageSlider({
  value,
  max,
  page,
  count,
  rtl = false,
  settle = false,
  cues,
  onChange,
}: {
  value: number;
  max: number;
  page: number;
  count: number;
  rtl?: boolean;
  settle?: boolean;
  cues: Cue[];
  onChange: (n: number) => void;
}) {
  const [seek, setSeek] = useState<number | null>(null);
  const timer = useRef(0);
  const change = useRef(onChange);
  change.current = onChange;
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const move = (n: number) => {
    if (!settle) return onChange(n);
    setSeek(n);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      setSeek(null);
      change.current(n);
    }, 150);
  };
  return (
    <>
      <div className="relative flex min-w-0 flex-1 items-center">
        <input
          type="range"
          min={1}
          max={Math.max(max, 1)}
          value={seek ?? value}
          onChange={(e) => move(Number(e.target.value))}
          // the reader's keys work again once the thumb is let go
          onPointerUp={(e) => e.currentTarget.blur()}
          className="h-11 w-full accent-accent"
          style={{ direction: rtl ? "rtl" : "ltr" }}
          aria-label={t("Page")}
        />
        {count > 1 &&
          cues.map((cue) => (
            <span
              key={cue.page}
              aria-hidden="true"
              title={cue.name}
              className="pointer-events-none absolute top-1.5 h-2.5 w-[3px] rounded-sm"
              style={{ [rtl ? "right" : "left"]: `calc(${((cue.page - 1) / (count - 1)) * 100}% - 1px)`, background: cue.color }}
            />
          ))}
      </div>
      <span className="shrink-0 whitespace-nowrap text-right text-[13px] tabular-nums text-fg/80">
        {seek ?? page} / {count}
      </span>
    </>
  );
}
