import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { MoreHorizontal } from "lucide-react";
import { t } from "../lib/i18n/core";
import { SheetActions, type RowAction } from "./list/actions";
import { Sheet } from "./ui";

const slot = "topbar-actions";

/** TopBarSlot is where a page puts its own buttons in a phone's top bar. */
export const TopBarSlot = () => <span id={slot} className="flex shrink-0 items-center" />;

/** TopBarActions puts a page's buttons at the end of a phone's top bar. */
export function TopBarActions({ children }: { children: ReactNode }) {
  const [box, setBox] = useState<HTMLElement | null>(null);
  // the bar may be drawn together with the page, so look once both stand
  useEffect(() => setBox(document.getElementById(slot)), []);
  return box && createPortal(children, box);
}

/** topBarButton is how a button in a phone's top bar looks. */
export const topBarButton = "inline-flex size-10 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-panel-2 hover:text-fg max-sm:size-11";

/** TopBarMenu is the three dots in a phone's top bar, with the page's actions in a sheet. */
export function TopBarMenu({ title, actions }: { title: string; actions: RowAction[] }) {
  const [open, setOpen] = useState(false);
  if (!actions.length) return null;
  return (
    <>
      <TopBarActions><button type="button" aria-label={t("More actions")} aria-expanded={open} onClick={() => setOpen(true)} className={topBarButton}><MoreHorizontal className="size-5" /></button></TopBarActions>
      {open && <Sheet title={title} onClose={() => setOpen(false)}><SheetActions actions={actions} done={() => setOpen(false)} /></Sheet>}
    </>
  );
}
