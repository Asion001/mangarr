import { useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import clsx from "clsx";
import { ChevronDown, MoreHorizontal } from "lucide-react";
import { t } from "../../lib/i18n/core";
import { Popover } from "../Popover";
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
  /** tap: pressing the row itself does this too. Only for what opens something, never for what changes it */
  tap?: boolean;
  /** primary is the one thing a page is for, in the accent color */
  primary?: boolean;
  disabled?: boolean;
  /** items make it a menu */
  items?: RowAction[];
  /** heading: only a title over the actions after it in a menu */
  heading?: boolean;
};

function MenuItems({ items, done }: { items: RowAction[]; done: () => void }) {
  const cls = (a: RowAction) => clsx("flex w-full items-center gap-2.5 whitespace-nowrap rounded-md px-2.5 py-1.5 text-left text-sm hover:bg-panel-2 focus:bg-panel-2 focus:outline-none disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0", a.danger ? "text-err" : "text-fg");
  return items.map((a, i) => {
    if (a.heading) return <div key={i} role="presentation" className={clsx("px-2.5 pb-1 pt-2 text-xs font-semibold text-muted", i > 0 && "mt-1 border-t border-border")}>{a.label}</div>;
    const line = a.danger && i > 0 && !items[i - 1].danger && <div role="separator" className="my-1 border-t border-border" />;
    return (
      <div key={i} role="presentation">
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
      {flat.filter((a) => a !== main).map((a, i) =>
        a.heading ? (
          <h3 key={i} className="px-2 pb-1 pt-4 text-sm font-semibold text-muted">{a.label}</h3>
        ) : a.to ? (
          <Link key={i} to={a.to} className={cls(a)} onClick={done}>{a.icon}{a.label}</Link>
        ) : a.href ? (
          <a key={i} href={a.href} download className={cls(a)} onClick={done}>{a.icon}{a.label}</a>
        ) : (
          <button key={i} type="button" disabled={a.disabled} className={cls(a)} onClick={() => { done(); a.run?.(); }}>{a.icon}{a.label}</button>
        ),
      )}
    </div>
  );
}
