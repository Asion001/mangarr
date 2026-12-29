import { t } from "../../lib/i18n/core";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import clsx from "clsx";
import { ChevronDown, X } from "lucide-react";
import { Button, IconButton, Switch } from "../../components/ui";
import { ChoiceChip } from "./ChoiceChip";

/** FilterGroup is one line of the filters: what it narrows by, and its choices. */
export type FilterGroup = {
  key: string;
  label: string;
  /** what is picked, as the folded line shows it; empty: nothing */
  value: string;
  body: ReactNode;
};

/** Choices are the values of a single-choice filter; clicking the picked one clears it. */
export function Choices({ label, value, options, onPick }: { label: string; value: string; options: { value: string; label: string; count?: number }[]; onPick: (v: string) => void }) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
      {options.map((o) => <ChoiceChip key={o.value} on={o.value === value} count={o.count} onClick={() => onPick(o.value === value ? "" : o.value)}>{o.label}</ChoiceChip>)}
    </div>
  );
}

function Group({ group, open, onToggle }: { group: FilterGroup; open: boolean; onToggle: () => void }) {
  const id = useId();
  return (
    <div className="border-t border-border">
      <h3>
        <button type="button" aria-expanded={open} aria-controls={open ? id : undefined} onClick={onToggle} className="flex min-h-11 w-full items-center gap-2.5 text-left text-sm max-sm:min-h-13">
          <span className="shrink-0 font-medium">{group.label}</span>
          <span className={clsx("min-w-0 flex-1 truncate text-right", group.value ? "text-accent-2" : "text-muted")}>{group.value || t("Any")}</span>
          <ChevronDown aria-hidden className={clsx("size-4 shrink-0 text-muted transition-transform motion-reduce:transition-none", open && "rotate-180")} />
        </button>
      </h3>
      {open && <div id={id} className="flex flex-col gap-2.5 pb-4 pt-0.5">{group.body}</div>}
    </div>
  );
}

/**
 * LibraryFilters are the library's filters, one folded line each. On a wide
 * screen they are a column beside the titles that stays open; otherwise they
 * open over the page: all of it on a phone, a panel at its side on a tablet.
 */
export function LibraryFilters({ wide, groups, following, onFollowing, onClear, onClose, showText }: {
  wide: boolean;
  groups: FilterGroup[];
  following: boolean;
  onFollowing: (v: boolean) => void;
  /** clears every filter; undefined when none is set */
  onClear?: () => void;
  onClose: () => void;
  /** the button that goes back to the titles, with how many match */
  showText: string;
}) {
  const titleId = useId();
  // one group at a time, so the others stay in view; the first in use starts open
  const [open, setOpen] = useState(() => groups.find((g) => g.value)?.key ?? "");
  const panel = useRef<HTMLElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (wide) return;
    const before = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    panel.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close.current();
      if (e.key !== "Tab" || !panel.current) return;
      const items = panel.current.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled)");
      const first = items[0], last = items[items.length - 1];
      if (e.shiftKey && (document.activeElement === first || document.activeElement === panel.current)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = overflow;
      document.removeEventListener("keydown", onKey);
      before?.focus();
    };
  }, [wide]);

  const clear = onClear && <Button variant="ghost" size={wide ? "sm" : "md"} onClick={() => onClear()}>{t("Clear all")}</Button>;
  const body = (
    <>
      <div className="flex min-h-11 items-center justify-between gap-3 text-sm max-sm:min-h-13">
        <span aria-hidden>{t("Only titles I follow")}</span>
        <Switch checked={following} onChange={onFollowing} label={<span className="sr-only">{t("Only titles I follow")}</span>} />
      </div>
      {groups.map((g) => <Group key={g.key} group={g} open={open === g.key} onToggle={() => setOpen(open === g.key ? "" : g.key)} />)}
    </>
  );

  if (wide) {
    return (
      <aside id="library-filters" aria-labelledby={titleId} className="sticky top-4 max-h-[calc(100dvh-2rem)] w-75 shrink-0 self-start overflow-y-auto overscroll-contain rounded-xl border border-border bg-panel px-4 py-3">
        <div className="flex min-h-9 items-center justify-between">
          <h2 id={titleId} className="font-semibold">{t("Filters")}</h2>
          {clear}
        </div>
        {body}
      </aside>
    );
  }
  return createPortal(
    <div className="fixed inset-0 z-50 flex justify-end bg-black/60" onMouseDown={onClose}>
      <section
        ref={panel}
        id="library-filters"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onMouseDown={(e) => e.stopPropagation()}
        className="flex h-dvh w-full flex-col bg-panel pt-[var(--safe-top)] text-fg outline-none sm:w-96 sm:border-l sm:border-border"
      >
        <header className="flex shrink-0 items-center justify-between py-2 pl-4 pr-2">
          <h2 id={titleId} className="text-xl font-semibold">{t("Filters")}</h2>
          <IconButton title={t("Close")} className="size-11" onClick={onClose}><X className="size-5" /></IconButton>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4">{body}</div>
        <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-border px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3">
          {clear}
          <Button variant="primary" className="ml-auto h-11 px-5" onClick={() => onClose()}>{showText}</Button>
        </footer>
      </section>
    </div>,
    document.body,
  );
}
