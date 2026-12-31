import { t } from "../../lib/i18n/core";
import { useMemo } from "react";
import type { ReaderSettings } from "./settings";
import { tapAction, type TapAction } from "./zones";

// every zone edge (thirds, fifths) falls on this grid
const N = 15;

export const zoneColour: Record<TapAction, string> = { prev: "fill-err/45", next: "fill-ok/45", menu: "fill-info/35" };

/** zoneCells is what a tap does on each square of the grid, row by row. */
function zoneCells(s: ReaderSettings): TapAction[] {
  return Array.from({ length: N * N }, (_, i) => tapAction(((i % N) + 0.5) / N, (Math.floor(i / N) + 0.5) / N, s));
}

/** ZonePicture draws the tap zones as coloured areas of the screen. */
export function ZonePicture({ s, className }: { s: ReaderSettings; className?: string }) {
  const cells = useMemo(() => zoneCells(s), [s]);
  return (
    <svg className={className} viewBox={`0 0 ${N} ${N}`} preserveAspectRatio="none" shapeRendering="crispEdges" aria-hidden="true">
      {cells.map((a, i) => (
        <rect key={i} x={i % N} y={Math.floor(i / N)} width={1} height={1} className={zoneColour[a]} />
      ))}
    </svg>
  );
}

/** TapZones shows where taps turn pages and open the menu, like Mihon's overlay. */
export function TapZones({ s }: { s: ReaderSettings }) {
  const labels = useMemo(() => {
    const sum: Record<TapAction, { x: number; y: number; n: number }> = { prev: { x: 0, y: 0, n: 0 }, next: { x: 0, y: 0, n: 0 }, menu: { x: 0, y: 0, n: 0 } };
    zoneCells(s).forEach((a, i) => {
      sum[a].x += ((i % N) + 0.5) / N;
      sum[a].y += (Math.floor(i / N) + 0.5) / N;
      sum[a].n++;
    });
    return (Object.keys(sum) as TapAction[]).filter((a) => sum[a].n > 0).map((a) => ({ a, x: sum[a].x / sum[a].n, y: sum[a].y / sum[a].n }));
  }, [s]);
  const name: Record<TapAction, string> = { prev: t("Previous"), next: t("Next"), menu: t("Menu") };
  return (
    // taps go through to the reader underneath; just off the screen's edges, or
    // Safari paints solid bars there (see Shade)
    <div data-testid="tap-zones" className="pointer-events-none fixed inset-3 z-10 overflow-hidden rounded-3xl" aria-hidden="true">
      <ZonePicture s={s} className="size-full" />
      {labels.map(({ a, x, y }) => (
        <div
          key={a}
          className="absolute -translate-x-1/2 -translate-y-1/2 rounded bg-black/60 px-2 py-1 text-sm font-medium text-fg"
          style={{ left: `${x * 100}%`, top: `${y * 100}%` }}
        >
          {name[a]}
        </div>
      ))}
    </div>
  );
}
