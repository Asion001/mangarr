import { type ReactNode, type RefObject } from "react";
import { useDevice } from "../lib/listView";
import { Popover } from "./Popover";
import { Sheet } from "./ui";

/** Panel is what a button opens beside itself: a popover, or on a phone a sheet from the bottom. */
export function Panel({ title, anchor, onClose, align, className, children }: { title: string; anchor: RefObject<HTMLElement | null>; onClose: () => void; align?: "left" | "right"; /** className is the popover's */ className?: string; children: ReactNode }) {
  if (useDevice() === "phone") return <Sheet title={title} onClose={onClose}>{children}</Sheet>;
  return <Popover anchor={anchor} label={title} align={align} onClose={onClose} className={className}>{children}</Popover>;
}
