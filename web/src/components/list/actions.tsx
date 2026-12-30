import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router";
import clsx from "clsx";
import { ChevronDown, MoreHorizontal } from "lucide-react";
import { t } from "../../lib/i18n/core";
import { Button, ButtonLink, buttonClass, IconButton, sheetRow } from "../ui";

/** RowAction is something to do with a row, a title or a selection, drawn as a button, in a menu or in a phone's sheet. */
export type RowAction = {
  label: string;
  icon?: ReactNode;
  run?: () => unknown;
  /** to is a page of the app, href a file to download */
  to?: string;
  href?: string;
  danger?: boolean;
  /** main actions are buttons of their own; the others wait in the menu */
  main?: boolean;
  /** primary is the one thing a page is for, in the accent color */
  primary?: boolean;
  disabled?: boolean;
  /** items make it a menu */
  items?: RowAction[];
};

/** Popover is a panel under the button that opened it, above everything that scrolls. Escape and a press outside close it. */
export function Popover({ anchor, onClose, children, className, label, role = "dialog" }: { anchor: RefObject<HTMLElement | null>; onClose: () => void; children: ReactNode; className?: string; label: string; role?: "dialog" | "menu" }) {
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ top?: number; bottom?: number; right: number; maxHeight: number }>();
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
      const right = Math.min(Math.max(8, window.innerWidth - a.right), Math.max(8, window.innerWidth - el.offsetWidth - 8));
      setAt(up ? { bottom: window.innerHeight - a.top + 4, right, maxHeight: a.top - 12 } : { top: a.bottom + 4, right, maxHeight: below });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [anchor]);
  useEffect(() => {
    const el = box.current;
    const opener = anchor.current;
    (el?.querySelector<HTMLElement>("[role=menuitem],input:not(:disabled),button:not(:disabled)") ?? el)?.focus({ preventScroll: true });
    const down = (e: PointerEvent) => {
      if (!el?.contains(e.target as Node) && !opener?.contains(e.target as Node)) close.current();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        opener?.focus();
        close.current();
      }
      if (role !== "menu" || (e.key !== "ArrowDown" && e.key !== "ArrowUp")) return;
      e.preventDefault();
      const items = Array.from(el?.querySelectorAll<HTMLElement>("[role=menuitem]:not(:disabled)") ?? []);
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
    <div ref={box} role={role} aria-label={label} tabIndex={-1} style={at ?? { top: 0, right: 0, visibility: "hidden" }} className={clsx("fixed z-[60] max-w-[calc(100vw-1rem)] overflow-y-auto rounded-lg border border-border bg-panel shadow-2xl outline-none", className)}>
      {children}
    </div>,
    document.body,
  );
}

function MenuItems({ items, done }: { items: RowAction[]; done: () => void }) {
  const cls = (a: RowAction) => clsx("flex w-full items-center gap-2.5 whitespace-nowrap rounded-md px-2.5 py-1.5 text-left text-sm hover:bg-panel-2 focus:bg-panel-2 focus:outline-none disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0", a.danger ? "text-err" : "text-fg");
  return items.map((a, i) => {
    const line = a.danger && i > 0 && !items[i - 1].danger && <div role="separator" className="my-1 border-t border-border" />;
    return (
      <div key={a.label} role="presentation">
        {line}
        {a.to ? (
          <Link role="menuitem" to={a.to} className={cls(a)} onClick={done}>{a.icon}{a.label}</Link>
        ) : a.href ? (
          <a role="menuitem" href={a.href} download className={cls(a)} onClick={done}>{a.icon}{a.label}</a>
        ) : (
          <button type="button" role="menuitem" disabled={a.disabled} className={cls(a)} onClick={() => { done(); a.run?.(); }}>{a.icon}{a.label}</button>
        )}
      </div>
    );
  });
}

/** MoreMenu is the three dots that hold the actions without a button of their own. */
export function MoreMenu({ items, label = t("More actions") }: { items: RowAction[]; label?: string }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLSpanElement>(null);
  const flat = items.flatMap((a) => a.items ?? [a]);
  if (!flat.length) return null;
  return (
    <span ref={button} className="inline-flex">
      <IconButton title={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}><MoreHorizontal className="size-4" /></IconButton>
      {open && <Popover role="menu" label={label} anchor={button} onClose={() => setOpen(false)} className="min-w-48 p-1"><MenuItems items={flat} done={() => setOpen(false)} /></Popover>}
    </span>
  );
}

/** ActionButton draws one action as a button, a link or a menu. */
export function ActionButton({ action: a, size = "sm", className, variant }: { action: RowAction; size?: "sm" | "md"; className?: string; variant?: "primary" | "secondary" | "danger" }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  className = clsx("[&_svg]:size-4 [&_svg]:shrink-0", className);
  const look = variant ?? (a.danger ? "danger" : a.primary ? "primary" : "secondary");
  if (a.items) {
    return (
      <span ref={wrap} className={clsx("inline-flex", className?.includes("flex-1") && "flex-1")}>
        <Button size={size} variant={look} className={clsx(className, "w-full")} icon={a.icon} disabled={a.disabled} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>{a.label}<ChevronDown className="size-3.5" /></Button>
        {open && <Popover role="menu" label={a.label} anchor={wrap} onClose={() => setOpen(false)} className="min-w-48 p-1"><MenuItems items={a.items} done={() => setOpen(false)} /></Popover>}
      </span>
    );
  }
  if (a.to) return <ButtonLink to={a.to} size={size} variant={look} icon={a.icon} className={className}>{a.label}</ButtonLink>;
  if (a.href) return <a href={a.href} download className={buttonClass(look, size, className)}>{a.icon}{a.label}</a>;
  return <Button size={size} variant={look} className={className} icon={a.icon} disabled={a.disabled} onClick={() => a.run?.()}>{a.label}</Button>;
}

/** RowActions is the end of a table row: its main actions as buttons, the rest behind the dots. A single action needs no menu. */
export function RowActions({ actions }: { actions: RowAction[] }) {
  const main = actions.filter((a) => a.main);
  const rest = actions.filter((a) => !a.main);
  const [only] = rest;
  const alone = rest.length === 1 && only.run && only.icon;
  return (
    <span className="inline-flex items-center justify-end gap-1">
      {main.map((a) => <ActionButton key={a.label} action={{ ...a, icon: undefined }} />)}
      {alone ? <IconButton className="[&_svg]:size-4" title={only.label} disabled={only.disabled} onClick={() => only.run?.()}>{only.icon}</IconButton> : <MoreMenu items={rest} />}
    </span>
  );
}

/** SheetActions lists actions in a phone's sheet, the first main one as a wide button. */
export function SheetActions({ actions, done }: { actions: RowAction[]; done: () => void }) {
  const flat = actions.flatMap((a) => a.items ?? [a]);
  const main = flat.find((a) => a.main && (a.run || a.to));
  const cls = (a: RowAction) => clsx(sheetRow, "[&_svg]:size-5 [&_svg]:shrink-0", a.danger && "text-err");
  return (
    <div className="flex flex-col">
      {main?.to && <ButtonLink to={main.to} variant="primary" className="mb-2 h-12! w-full text-base! [&_svg]:size-5" icon={main.icon} onClick={done}>{main.label}</ButtonLink>}
      {main?.run && <Button variant="primary" className="mb-2 h-12! w-full text-base!" disabled={main.disabled} onClick={() => { done(); main.run?.(); }}>{main.icon}{main.label}</Button>}
      {flat.filter((a) => a !== main).map((a) =>
        a.to ? (
          <Link key={a.label} to={a.to} className={cls(a)} onClick={done}>{a.icon}{a.label}</Link>
        ) : a.href ? (
          <a key={a.label} href={a.href} download className={cls(a)} onClick={done}>{a.icon}{a.label}</a>
        ) : (
          <button key={a.label} type="button" disabled={a.disabled} className={cls(a)} onClick={() => { done(); a.run?.(); }}>{a.icon}{a.label}</button>
        ),
      )}
    </div>
  );
}
