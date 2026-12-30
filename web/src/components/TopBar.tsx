import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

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
