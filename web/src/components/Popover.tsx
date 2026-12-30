import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import clsx from "clsx";

/** Popover is a panel under the button that opened it, above everything that scrolls. Escape and a press outside close it. align is the edge of the button it lines up with. */
export function Popover({ anchor, onClose, children, className, label, role = "dialog", align = "right", id }: { anchor: RefObject<HTMLElement | null>; onClose: () => void; children: ReactNode; className?: string; label: string; role?: "dialog" | "menu"; align?: "left" | "right"; id?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ top?: number; bottom?: number; left?: number; right?: number; maxHeight: number }>();
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useLayoutEffect(() => {
    const place = () => {
      const a = anchor.current?.getBoundingClientRect();
      const el = box.current;
      if (!a || !el) return;
      const below = window.innerHeight - a.bottom - 12;
      const up = below < Math.min(el.scrollHeight, 260) && a.top > below;
      const inside = (at: number, width: number) => Math.min(Math.max(8, at), Math.max(8, width - el.offsetWidth - 8));
      const side = align === "left" ? { left: inside(a.left, window.innerWidth) } : { right: inside(window.innerWidth - a.right, window.innerWidth) };
      setAt(up ? { bottom: window.innerHeight - a.top + 4, ...side, maxHeight: a.top - 12 } : { top: a.bottom + 4, ...side, maxHeight: below });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [anchor, align]);
  useEffect(() => {
    const el = box.current;
    const opener = anchor.current;
    (el?.querySelector<HTMLElement>("[role^=menuitem],input:not(:disabled),button:not(:disabled)") ?? el)?.focus({ preventScroll: true });
    const down = (e: PointerEvent) => {
      if (!el?.contains(e.target as Node) && !opener?.contains(e.target as Node)) close.current();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation(); // a dialog around it stays open
        opener?.querySelector<HTMLElement>("button")?.focus();
        close.current();
      }
      if (role !== "menu" || (e.key !== "ArrowDown" && e.key !== "ArrowUp")) return;
      e.preventDefault();
      const items = Array.from(el?.querySelectorAll<HTMLElement>("[role^=menuitem]:not(:disabled)") ?? []);
      const i = items.indexOf(document.activeElement as HTMLElement);
      items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
    };
    // a list scrolled under a menu would leave it pointing at another row; a
    // scroll that ended just before it opened reports late and moves nothing
    const was = opener?.getBoundingClientRect().top ?? 0;
    const scroll = (e: Event) => {
      if (role === "menu" && !el?.contains(e.target as Node) && Math.abs((opener?.getBoundingClientRect().top ?? 0) - was) > 2) close.current();
    };
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("keydown", key);
    window.addEventListener("scroll", scroll, true);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("keydown", key);
      window.removeEventListener("scroll", scroll, true);
    };
  }, [anchor, role]);
  return createPortal(
    <div ref={box} id={id} role={role} aria-label={label} tabIndex={-1} style={at ?? { top: 0, right: 0, visibility: "hidden" }} className={clsx("fixed z-[60] max-w-[calc(100vw-1rem)] overflow-y-auto rounded-lg border border-border bg-panel shadow-2xl outline-none", className)}>
      {children}
    </div>,
    document.body,
  );
}
