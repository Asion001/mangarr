import type { ReactNode } from "react";
import clsx from "clsx";

/** ChoiceChip is one value to pick in the library's filters; a second click unpicks it. */
export function ChoiceChip({ on, count, onClick, children }: { on: boolean; count?: number; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={clsx(
        "inline-flex min-h-8 max-w-full items-center gap-1.5 rounded-full border px-3 text-left text-sm max-sm:min-h-11 max-sm:px-3.5",
        on ? "border-accent bg-accent/15 text-accent-2" : "border-border bg-bg text-fg hover:bg-panel-2",
      )}
    >
      <span className="min-w-0 truncate">{children}</span>
      {count !== undefined && <span className="text-xs tabular-nums opacity-70">{count}</span>}
    </button>
  );
}
