import { Popover } from "./Popover";
import { t, label as translateLabel } from "../lib/i18n/core";
import { useDocumentTitle } from "../lib/documentTitle";
import { type ComponentProps, useEffect, useId, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type MouseEvent as ReactMouseEvent, type ReactNode, type RefObject, type SelectHTMLAttributes, type TextareaHTMLAttributes } from "react";
import { createPortal } from "react-dom";
import clsx from "clsx";
import { Link, type LinkProps } from "react-router";
import { ChevronDown, Download, Eye, EyeOff, Loader2, Lock, X, Plus, Trash2 } from "lucide-react";

type Variant = "primary" | "secondary" | "danger" | "ghost";

/** buttonClass is how a Button looks, for things that aren't buttons (links). */
export function buttonClass(variant: Variant, size: "sm" | "md", className?: string) {
  return clsx(
    "inline-flex items-center justify-center gap-1.5 rounded-md font-medium transition-[color,background-color,border-color,transform] duration-150 active:scale-[0.97] motion-reduce:active:scale-100 disabled:cursor-not-allowed disabled:opacity-50 disabled:active:scale-100",
    size === "sm" ? "h-7 px-2.5 text-xs" : "h-9 px-3.5 text-sm",
    variant === "primary" && "bg-primary text-white hover:bg-primary-hover",
    variant === "secondary" && "border border-border bg-panel-2 text-fg hover:bg-border",
    variant === "danger" && "bg-danger text-white hover:bg-danger-hover",
    variant === "ghost" && "text-muted hover:bg-panel-2 hover:text-fg",
    className,
  );
}

/** ButtonLink is a link that looks like a Button, instead of a button inside a link. */
export function ButtonLink({ variant = "secondary", size = "md", icon, className, children, ...rest }: LinkProps & { variant?: Variant; size?: "sm" | "md"; icon?: ReactNode }) {
  return <Link {...rest} className={buttonClass(variant, size, className)}>{icon}{children}</Link>;
}

/** DownloadLink is a link to a file that looks like a Button; the browser downloads it itself. */
export function DownloadLink({ href, variant = "secondary", size = "md", icon, className, title, label, children }: { href: string; variant?: Variant; size?: "sm" | "md"; icon?: ReactNode; className?: string; title?: string; label?: string; children: ReactNode }) {
  return <a href={href} download title={title} aria-label={label} className={buttonClass(variant, size, className)}>{icon ?? <Download className={size === "sm" ? "size-3.5" : "size-4"} />}{children}</a>;
}

export function Button({
  variant = "secondary",
  size = "md",
  loading,
  icon,
  className,
  children,
  onClick,
  ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onClick"> & { variant?: Variant; size?: "sm" | "md"; loading?: boolean; icon?: ReactNode; onClick?: (event: ReactMouseEvent<HTMLButtonElement>) => unknown }) {
  // an onClick that returns a promise shows the spinner until it settles
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const click = (event: ReactMouseEvent<HTMLButtonElement>) => {
    const result = onClick?.(event);
    if (result && typeof (result as Promise<unknown>).finally === "function") {
      setBusy(true);
      void (result as Promise<unknown>).catch(() => undefined).finally(() => { if (mounted.current) setBusy(false); });
    }
  };
  loading = loading || busy;
  return (
    <button
      {...rest}
      onClick={onClick && click}
      disabled={rest.disabled || loading}
      aria-busy={loading || undefined}
      className={buttonClass(variant, size, className)}
    >
      {loading ? <Loader2 className="size-4 animate-spin" /> : icon}
      {children}
    </button>
  );
}

const iconButtonCls = "inline-flex size-8 items-center justify-center rounded-md text-muted transition-[color,background-color,transform] hover:bg-panel-2 hover:text-fg active:scale-90 active:bg-panel-2 disabled:opacity-40 disabled:active:scale-100";

/** IconDownloadLink is a DownloadLink that looks like an IconButton. */
export function IconDownloadLink({ href, title }: { href: string; title: string }) {
  return <a href={href} download title={title} aria-label={title} className={iconButtonCls}><Download className="size-4" /></a>;
}

export function IconButton({ title, className, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { title: string }) {
  return (
    <button
      {...rest}
      title={title}
      aria-label={title}
      className={clsx(iconButtonCls, className)}
    >
      {children}
    </button>
  );
}

/** TextButton is an action that reads as a link, inside or under a text. */
export function TextButton({ className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" {...rest} className={clsx("font-medium text-accent-2 hover:underline disabled:opacity-50", className)} />;
}

/** Chip is one value of a few to pick; as one of a set where only one counts, give it role="radio". */
export function Chip({ on, count, size = "md", role, className, children, ...rest }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "role"> & { on: boolean; count?: number; size?: "sm" | "md" | "lg" | /** many together in a sheet */ "sheet"; role?: "radio" }) {
  return (
    <button
      type="button"
      {...rest}
      role={role}
      aria-checked={role ? on : undefined}
      aria-pressed={role ? undefined : on}
      className={clsx(
        "inline-flex max-w-full shrink-0 items-center gap-1.5 rounded-full border text-left font-medium disabled:opacity-50",
        size !== "sheet" && "max-sm:min-h-11 max-sm:px-3.5",
        size === "sm" ? "h-7 px-3 text-xs" : size === "lg" ? "h-11 px-4 text-sm" : size === "sheet" ? "h-9 px-3 text-sm" : "min-h-8 px-3 text-sm",
        on ? "border-accent bg-accent/15 text-fg" : "border-border text-muted hover:text-fg",
        className,
      )}
    >
      <span className="min-w-0 truncate">{children}</span>
      {count !== undefined && <span className="text-xs tabular-nums opacity-70">{count}</span>}
    </button>
  );
}

const inputCls =
  "rounded-md border border-border bg-bg px-3 py-2 text-sm text-fg placeholder:text-muted/60 focus:border-accent focus:outline-none disabled:opacity-60";

// full width unless the caller sets an explicit width class
const width = (className?: string) => (/(^|\s)(w-|flex-1)/.test(className ?? "") ? "" : "w-full");

export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={clsx(inputCls, width(props.className), props.className)} />;
}

// the server sends a stored secret back as a mask (•••••••• or ********)
const isMask = (v: string) => /^(•{4,}|\*{4,})$/.test(v);

/**
 * SecretInput is a password field with a button that shows or hides what is
 * typed. A stored secret comes back masked: the field then shows an empty
 * box saying so, typing replaces it, and clearing the box keeps it.
 */
export function SecretInput({ value, onChange, className, ...rest }: Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type"> & { value: string; onChange: (v: string) => void }) {
  const [shown, setShown] = useState(false);
  const [mask, setMask] = useState(() => (isMask(value) ? value : ""));
  useEffect(() => {
    if (isMask(value)) setMask(value);
  }, [value]);
  const saved = isMask(value);
  return (
    <div className={clsx("relative", width(className), className)}>
      <input
        {...rest}
        type={shown ? "text" : "password"}
        autoComplete="new-password"
        spellCheck={false}
        value={saved ? "" : value}
        placeholder={saved ? t("Saved. Type to replace it.") : rest.placeholder}
        onChange={(e) => onChange(e.target.value === "" && mask ? mask : e.target.value)}
        className={clsx(inputCls, "w-full pr-9", shown && "font-mono")}
      />
      {!rest.disabled && !rest.readOnly && (
        <button
          type="button"
          onClick={() => setShown(!shown)}
          aria-label={shown ? t("Hide") : t("Show")}
          aria-pressed={shown}
          className="absolute inset-y-0 right-0 flex w-9 items-center justify-center text-muted hover:text-fg"
        >
          {shown ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
        </button>
      )}
    </div>
  );
}

export function Textarea(props: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...props} className={clsx(inputCls, "min-h-20", width(props.className), props.className)} />;
}

export function Select({ children, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select {...props} className={clsx(inputCls, "pr-9", width(props.className), props.className)}>
      {children}
    </select>
  );
}

const tickCls = "size-4 shrink-0 cursor-pointer accent-(--color-accent) disabled:cursor-default disabled:opacity-60";

/** Checkbox and Radio are the app's ticks; the text beside one goes in a label around both. */
export function Checkbox({ className, ...rest }: Omit<ComponentProps<"input">, "type">) {
  return <input type="checkbox" {...rest} className={clsx(tickCls, className)} />;
}

export function Radio({ className, ...rest }: Omit<ComponentProps<"input">, "type">) {
  return <input type="radio" {...rest} className={clsx(tickCls, className)} />;
}

export function Switch({
  checked,
  onChange,
  label,
  disabled,
  env,
  row,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label?: ReactNode;
  disabled?: boolean;
  /** Environment variable that pins this value (renders it locked). */
  env?: string;
  /** row fills the line: the label at its start, the switch at its end. */
  row?: boolean;
}) {
  disabled = disabled || !!env;
  return (
    <label className={clsx("cursor-pointer select-none items-center text-sm", row ? "flex min-h-11 w-full flex-row-reverse justify-between gap-4" : "inline-flex gap-2", disabled && "opacity-50")}>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={clsx("relative h-5 w-9 shrink-0 rounded-full transition-colors", checked ? "bg-ok" : "bg-border")}
      >
        <span className={clsx("absolute top-0.5 size-4 rounded-full bg-white transition-all", checked ? "left-4.5" : "left-0.5")} />
      </button>
      {label}
      <EnvLock env={env} />
    </label>
  );
}

/** EnvLock marks a value pinned by an environment variable. */
export function EnvLock({ env }: { env?: string }) {
  if (!env) return null;
  return (
    <span className="inline-flex items-center gap-1 text-xs font-normal text-warn" title={t("Set by environment variable {env}; change it in your container config.", { env })}>
      <Lock size={12} aria-label={t("Locked")} />
      env
    </span>
  );
}

/** Locked disables every control inside when env is set. */
export function Locked({ env, children }: { env?: string; children: ReactNode }) {
  return (
    <fieldset disabled={!!env} className="contents">
      {children}
    </fieldset>
  );
}

export function Field({
  label,
  help,
  children,
  className,
  env,
}: {
  label: ReactNode;
  help?: ReactNode;
  children: ReactNode;
  className?: string;
  /** Environment variable that pins this field (renders it locked). */
  env?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const id = useId();
  const [target, setTarget] = useState<string>();
  // The control is whatever the page puts in, so it is tied to the label
  // once it's there: every control without a name of its own gets the
  // label's, and clicking the label goes to the first.
  useLayoutEffect(() => {
    const own = Array.from(box.current?.querySelectorAll<HTMLElement>("input:not([type=hidden]),select,textarea") ?? []).filter(
      (el) => el.closest("[data-field]") === box.current && !el.closest("label"),
    );
    for (const el of own) {
      if (!el.hasAttribute("aria-label") && !el.hasAttribute("aria-labelledby")) el.setAttribute("aria-labelledby", `${id}label`);
      if (help && !el.hasAttribute("aria-describedby")) el.setAttribute("aria-describedby", `${id}help`);
    }
    const first = own[0];
    if (first && !first.id) first.id = `${id}control`;
    setTarget(first?.id);
  });
  return (
    <div ref={box} data-field role={target ? undefined : "group"} aria-labelledby={target ? undefined : `${id}label`} className={clsx("flex flex-col gap-1.5", className)}>
      <label id={`${id}label`} htmlFor={target} className="flex flex-wrap items-center gap-2 text-sm font-medium text-fg">
        {label}
        <EnvLock env={env} />
      </label>
      <Locked env={env}>{children}</Locked>
      {env && (
        <p className="text-xs break-all text-warn">{t("Set by") + " "}<code>{env}</code>
        </p>
      )}
      {help && <p id={`${id}help`} className="text-xs text-muted">{help}</p>}
    </div>
  );
}

export function Card({ id, title, actions, children, className }: { id?: string; title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section id={id} className={clsx("scroll-mt-4 rounded-lg border border-border bg-panel", className)}>
      {(title || actions) && (
        <header className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
          <h2 className="text-sm font-semibold">{title}</h2>
          <div className="flex items-center gap-2">{actions}</div>
        </header>
      )}
      <div className="p-4">{children}</div>
    </section>
  );
}

/** Badge is a small label. On a picture use tone "cover": the tinted ones can't be read there. */
export function Badge({ tone = "default", children, title }: { tone?: "default" | "ok" | "warn" | "err" | "info" | "accent" | "cover"; children: ReactNode; title?: string }) {
  return (
    <span
      title={title}
      className={clsx(
        "inline-flex items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 text-xs font-medium",
        tone === "default" && "bg-panel-2 text-muted",
        tone === "ok" && "bg-ok/15 text-ok",
        tone === "warn" && "bg-warn/15 text-warn",
        tone === "err" && "bg-err/15 text-err",
        tone === "info" && "bg-info/15 text-info",
        tone === "accent" && "bg-accent/15 text-accent-2",
        tone === "cover" && "bg-black/80 text-white",
      )}
    >
      {children}
    </span>
  );
}

export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={clsx("size-5 animate-spin text-muted", className)} />;
}

export function Loading() {
  return (
    <div className="flex items-center justify-center p-10">
      <Spinner />
    </div>
  );
}

export function EmptyState({ title, children, icon }: { title: string; children?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border p-10 text-center">
      {icon && <div className="text-muted">{icon}</div>}
      <div className="font-medium">{title}</div>
      {children && <div className="max-w-md text-sm text-muted">{children}</div>}
    </div>
  );
}

export function ErrorBox({ error }: { error: unknown }) {
  return (
    <div className="rounded-md border border-err/50 bg-err/10 p-3 text-sm text-err">{error instanceof Error ? error.message : String(error)}</div>
  );
}

export function Progress({ value, tone = "accent" }: { value: number; tone?: "accent" | "ok" | "warn" | "err" }) {
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-border">
      <div
        className={clsx(
          "h-full rounded-full transition-all",
          tone === "accent" && "bg-accent",
          tone === "ok" && "bg-ok",
          tone === "warn" && "bg-warn",
          tone === "err" && "bg-err",
        )}
        style={{ width: `${Math.max(0, Math.min(100, value))}%` }}
      />
    </div>
  );
}

export type MenuItem = { label: string; onSelect: () => void; icon?: ReactNode; danger?: boolean; hidden?: boolean } | { section: string };

/**
 * Menu is a button that opens a list of actions: arrow keys move between
 * items, Escape or a press outside closes it.
 */
export function Menu({ label, icon, items, align = "left", size, className }: { label: ReactNode; icon?: ReactNode; items: MenuItem[]; align?: "left" | "right"; size?: "sm" | "md"; className?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const shown = items.filter((it) => !("hidden" in it && it.hidden));
  return (
    <div ref={ref} className="relative inline-block">
      <Button icon={icon} size={size} className={className} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        {label}
        <ChevronDown className="size-3.5" />
      </Button>
      {open && (
        <Popover role="menu" anchor={ref} align={align} label={typeof label === "string" ? label : t("More actions")} onClose={() => setOpen(false)} className="min-w-60 p-1">
          {shown.map((it, i) =>
            "section" in it && !it.section ? (
              <div key={i} role="separator" className="my-1 border-t border-border" />
            ) : "section" in it ? (
              <div key={i} role="presentation" className={clsx("px-2.5 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-muted", i > 0 && "mt-1 border-t border-border")}>
                {it.section}
              </div>
            ) : (
              <button
                key={i}
                type="button"
                role="menuitem"
                onClick={() => {
                  ref.current?.querySelector("button")?.focus(); // where a dialog opened from here returns to
                  setOpen(false);
                  it.onSelect();
                }}
                className={clsx("flex w-full items-center gap-2 whitespace-nowrap rounded-md px-2.5 py-1.5 text-left text-sm hover:bg-panel-2 focus:bg-panel-2 focus:outline-none", it.danger ? "text-err" : "text-fg")}
              >
                {it.icon}
                {it.label}
              </button>
            ),
          )}
        </Popover>
      )}
    </div>
  );
}

// unsavedChanges is set while a SaveBar has something to save.
let unsavedChanges = false;

/** confirmLeave asks before navigating away from unsaved changes; true means go ahead. */
export function confirmLeave() {
  return !unsavedChanges || window.confirm(t("Leave without saving your changes?"));
}

/**
 * SaveBar sticks to the bottom of a settings page while it has unsaved
 * changes, and asks before a link or closing the tab throws them away.
 * Navigation that isn't a link (a select, a button) asks with confirmLeave.
 */
export function SaveBar({ dirty, saving, onSave, onDiscard }: { dirty: boolean; saving?: boolean; onSave: () => void; onDiscard: () => void }) {
  useEffect(() => {
    if (!dirty) return;
    unsavedChanges = true;
    const beforeUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    // BrowserRouter can't block navigation, so catch in-app links before they route
    const click = (e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || a.target === "_blank") return;
      if (!window.confirm(t("Leave without saving your changes?"))) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener("beforeunload", beforeUnload);
    document.addEventListener("click", click, true);
    return () => {
      unsavedChanges = false;
      window.removeEventListener("beforeunload", beforeUnload);
      document.removeEventListener("click", click, true);
    };
  }, [dirty]);
  if (!dirty) return null;
  return (
    <div role="region" aria-label={t("Unsaved changes")} className="sticky bottom-[calc(1rem+var(--tabbar-h))] z-10 mt-6 flex flex-wrap items-center gap-3 rounded-xl border border-border bg-panel-2/95 py-3 pl-4 pr-3 shadow-xl backdrop-blur">
      <span aria-hidden className="size-2 rounded-full bg-warn" />
      <span className="flex-1 text-sm font-medium">{t("Unsaved changes")}</span>
      <Button disabled={saving} onClick={onDiscard}>{t("Discard")}</Button>
      <Button variant="primary" loading={saving} onClick={onSave}>{t("Save changes")}</Button>
    </div>
  );
}

export function PageHeader({ title, subtitle, actions, docTitle }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; docTitle?: string }) {
  useDocumentTitle(docTitle ?? (typeof title === "string" ? title : undefined));
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-xl font-semibold">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-muted">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

type ModalProps = {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  size?: "sm" | "md" | "lg" | "xl";
  /**
   * Ask before Escape, the X or a click outside drops what was changed in
   * the dialog. On by default when it has a footer (its Save is there);
   * turn it off once there is nothing left to save.
   */
  guard?: boolean;
};

// openDialogs are the dialogs on screen, the top one last: only it takes keys.
const openDialogs: HTMLElement[] = [];

export function Modal({ open, ...props }: ModalProps) {
  return open ? <Dialog {...props} /> : null;
}

/** useDialog holds the focus and the keys in a dialog while it is open, and gives the focus back after. */
function useDialog(box: RefObject<HTMLDivElement | null>, leave: () => void) {
  const [opener] = useState(() => document.activeElement);
  const latest = useRef(leave);
  useEffect(() => {
    latest.current = leave;
  });
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    openDialogs.push(el);
    if (!el.contains(document.activeElement)) el.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (openDialogs.at(-1) !== el) return;
      if (e.key === "Escape") return latest.current();
      if (e.key !== "Tab") return;
      const items = Array.from(el.querySelectorAll<HTMLElement>('a[href],button,input,select,textarea,summary,[tabindex="0"]')).filter(
        (x) => !x.matches(":disabled") && x.tabIndex >= 0 && x.getClientRects().length > 0,
      );
      const first = items[0];
      const last = items.at(-1);
      const at = document.activeElement;
      if (!el.contains(at) || (e.shiftKey ? at === first || at === el : at === last)) {
        e.preventDefault();
        (e.shiftKey ? last : first)?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      openDialogs.splice(openDialogs.indexOf(el), 1);
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [opener]);
}

function Dialog({ onClose, title, children, footer, size = "md", guard = !!footer }: Omit<ModalProps, "open">) {
  const titleId = useId();
  const box = useRef<HTMLDivElement>(null);
  const changed = useRef(false);
  const leave = () => {
    if (guard && changed.current && !window.confirm(t("Close without saving your changes?"))) return;
    onClose();
  };
  useDialog(box, leave);
  // only this dialog's own controls count, not those of one opened from it
  const touched = (target: EventTarget) => {
    if ((target as Element).closest("[role=dialog]") === box.current) changed.current = true;
  };
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/60 p-4 pt-[8vh]" onMouseDown={(e) => {
        if (e.target !== e.currentTarget) return;
        e.preventDefault(); // the press would take the focus from where closing puts it
        leave();
      }}>
      <div
        ref={box}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onMouseDown={(e) => e.stopPropagation()}
        onChange={(e) => touched(e.target)}
        onClick={(e) => (e.target as Element).closest("[role=switch],[role=radio]") && touched(e.target)}
        className={clsx(
          "w-full rounded-xl outline-none border border-border bg-panel shadow-2xl",
          size === "sm" && "max-w-md",
          size === "md" && "max-w-xl",
          size === "lg" && "max-w-3xl",
          size === "xl" && "max-w-5xl",
        )}
      >
        <header className="flex items-center justify-between border-b border-border px-5 py-3.5">
          <h2 id={titleId} className="font-semibold">{title}</h2>
          <IconButton title={t("Close")} onClick={leave}>
            <X className="size-4" />
          </IconButton>
        </header>
        <div className="max-h-[70vh] overflow-y-auto px-5 py-4">{children}</div>
        {footer && <footer className="flex justify-end gap-2 border-t border-border px-5 py-3">{footer}</footer>}
      </div>
    </div>
  );
}

/**
 * Sheet is a phone's dialog: it comes up from the bottom edge with large
 * rows, or takes the whole screen (full) when there is a lot to choose from.
 */
export function Sheet({ title, lead, sub, onClose, children, footer, full }: { title: string; /** lead stands before the title, like a cover */ lead?: ReactNode; sub?: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; full?: boolean }) {
  const titleId = useId();
  const box = useRef<HTMLDivElement>(null);
  useDialog(box, onClose);
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end bg-black/60" onMouseDown={(e) => {
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        onClose();
      }}>
      <div ref={box} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} className={clsx("flex w-full flex-col bg-panel outline-none", full ? "h-full pt-[env(safe-area-inset-top)]" : "max-h-[88dvh] rounded-t-xl border-t border-border")}>
        <header className="flex shrink-0 items-start gap-3 border-b border-border px-4 py-2.5">
          {lead}
          <div className="min-w-0 flex-1 self-center">
            <h2 id={titleId} className="text-lg font-semibold leading-6">{title}</h2>
            {sub && <div className="text-sm text-muted">{sub}</div>}
          </div>
          <button type="button" aria-label={t("Close")} onClick={onClose} className="-mr-2 inline-flex size-11 shrink-0 items-center justify-center rounded-md text-fg active:bg-panel-2"><X className="size-5" /></button>
        </header>
        <div className={clsx("min-h-0 overflow-y-auto overscroll-contain px-4 pt-3", footer ? "pb-3" : "pb-[calc(1rem+env(safe-area-inset-bottom))]", full && "flex-1")}>{children}</div>
        {footer && <footer className="flex shrink-0 gap-3 border-t border-border px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] *:flex-1">{footer}</footer>}
      </div>
    </div>,
    document.body,
  );
}

/** SheetRow is one large choice in a Sheet. */
/**
 * Drawer is a dialog at the right edge, for looking closely at one thing of a
 * list; over and sub stand above and below its title, head under both.
 */
export function Drawer({ title, over, sub, lead, head, onClose, children, footer, wide }: { title: string; over?: ReactNode; sub?: ReactNode; lead?: ReactNode; head?: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const titleId = useId();
  const box = useRef<HTMLDivElement>(null);
  useDialog(box, onClose);
  return (
    <div className="fixed inset-0 z-50 bg-black/60" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={box} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} className={clsx("absolute inset-y-0 right-0 flex w-full flex-col border-l border-border bg-panel shadow-2xl outline-none", wide ? "max-w-3xl" : "max-w-xl")}>
        <header className="flex flex-col gap-3 border-b border-border px-5 py-4">
          <div className="flex items-start gap-3.5">
            {lead}
            <div className="min-w-0 flex-1">
              {over && <div className="text-xs text-muted">{over}</div>}
              <h2 id={titleId} className="text-lg font-semibold leading-6">{title}</h2>
              {sub && <div className="mt-1 text-sm text-muted">{sub}</div>}
            </div>
            <IconButton title={t("Close")} onClick={onClose}><X className="size-4" /></IconButton>
          </div>
          {head}
        </header>
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">{children}</div>
        {footer && <footer className="flex flex-wrap items-center gap-2.5 border-t border-border px-5 py-3.5">{footer}</footer>}
      </div>
    </div>
  );
}

/** AddTile is the dashed box at the end of a group of cards that adds another. */
export function AddTile({ className, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" {...rest} className={clsx("flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-dashed border-border p-3 text-sm font-medium text-muted hover:border-muted hover:text-fg", className)}><Plus aria-hidden className="size-4 shrink-0" />{children}</button>;
}

export const sheetRow = "flex min-h-13 w-full items-center gap-3.5 rounded-md px-2 text-left text-base active:bg-panel-2 disabled:opacity-50";

export function Confirm({
  open,
  title,
  message,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  danger,
  onConfirm,
  onClose,
  loading,
  children,
}: {
  open: boolean;
  title: string;
  message: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onClose: () => void;
  loading?: boolean;
  children?: ReactNode;
}) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      size="sm"
      guard={false}
      footer={
        <>
          <Button onClick={onClose}>{translateLabel(cancelLabel)}</Button>
          <Button variant={danger ? "danger" : "primary"} loading={loading} onClick={onConfirm}>
            {translateLabel(confirmLabel)}
          </Button>
        </>
      }
    >
      <div className="text-sm text-muted">{message}</div>
      {children}
    </Modal>
  );
}

export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: { value: T; label: ReactNode }[]; value: T; onChange: (v: T) => void }) {
  return (
    <div className="mb-4 flex gap-1 overflow-x-auto border-b border-border">
      {tabs.map((t) => (
        <button
          key={t.value}
          type="button"
          aria-pressed={value === t.value}
          onClick={() => onChange(t.value)}
          className={clsx(
            "-mb-px shrink-0 whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium",
            value === t.value ? "border-accent text-fg" : "border-transparent text-muted hover:text-fg",
          )}
        >
          {typeof t.label === "string" ? translateLabel(t.label) : t.label}
        </button>
      ))}
    </div>
  );
}

/** Segmented picks one of a few values (a compact radio group). */
export function Segmented<T extends string | number>({
  value,
  options,
  onChange,
  label,
  disabled,
}: {
  value: T;
  options: { value: T; label: ReactNode }[];
  onChange: (v: T) => void;
  /** accessible name of the group */
  label: string;
  disabled?: boolean;
}) {
  return (
    <div role="radiogroup" aria-label={label} className={clsx("inline-flex w-fit max-w-full flex-wrap rounded-md border border-border bg-bg p-0.5", disabled && "opacity-50")}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={String(o.value)}
            type="button"
            role="radio"
            aria-checked={on}
            disabled={disabled}
            onClick={() => !on && onChange(o.value)}
            className={clsx("rounded px-3 py-1 text-xs font-medium max-sm:min-h-10 max-sm:text-sm", on ? "bg-panel-2 text-fg" : "text-muted hover:text-fg")}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** TagInput edits a list of strings (patterns, URLs, tags). */
export function TagInput({ value, onChange, placeholder }: { value: string[]; onChange: (v: string[]) => void; placeholder?: string }) {
  const [draft, setDraft] = useState("");
  const add = () => {
    const v = draft.trim();
    if (v && !value.includes(v)) onChange([...value, v]);
    setDraft("");
  };
  return (
    <div className="flex flex-col gap-2">
      {value.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {value.map((v, i) => (
            <span key={v + i} className="inline-flex max-w-full items-center gap-1 rounded bg-panel-2 px-2 py-1 text-xs">
              <span className="truncate">{v}</span>
              <button type="button" aria-label={t("Remove {name}", { name: v })} className="text-muted hover:text-err" onClick={() => onChange(value.filter((_, j) => j !== i))}>
                <X className="size-3" />
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="flex gap-2">
        <Input
          value={draft}
          placeholder={placeholder}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              add();
            }
          }}
        />
        <Button type="button" onClick={add} icon={<Plus className="size-4" />}>{t("Add")}</Button>
      </div>
    </div>
  );
}

/** KeyValueEditor edits a string map (headers, path mappings). */
export function KeyValueEditor({
  value,
  onChange,
  keyPlaceholder = "key",
  valuePlaceholder = "value",
}: {
  value: Record<string, string>;
  onChange: (v: Record<string, string>) => void;
  keyPlaceholder?: string;
  valuePlaceholder?: string;
}) {
  const [rows, setRows] = useState<[string, string][]>(() => Object.entries(value ?? {}));
  const commit = (next: [string, string][]) => {
    setRows(next);
    const out: Record<string, string> = {};
    for (const [k, v] of next) if (k.trim()) out[k.trim()] = v;
    onChange(out);
  };
  return (
    <div className="flex flex-col gap-2">
      {rows.map(([k, v], i) => (
        <div key={i} className="flex gap-2">
          <Input value={k} placeholder={keyPlaceholder} onChange={(e) => commit(rows.map((r, j) => (j === i ? [e.target.value, r[1]] : r)))} />
          <Input value={v} placeholder={valuePlaceholder} onChange={(e) => commit(rows.map((r, j) => (j === i ? [r[0], e.target.value] : r)))} />
          <IconButton title={t("Remove")} type="button" onClick={() => commit(rows.filter((_, j) => j !== i))}>
            <Trash2 className="size-4" />
          </IconButton>
        </div>
      ))}
      <div>
        <Button type="button" size="sm" onClick={() => setRows([...rows, ["", ""]])} icon={<Plus className="size-3.5" />}>{t("Add row")}</Button>
      </div>
    </div>
  );
}

export function Table({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={clsx("overflow-x-auto rounded-lg border border-border", className)}>
      <table className="w-full text-left text-sm">{children}</table>
    </div>
  );
}

export function Th({ children, className }: { children?: ReactNode; className?: string }) {
  return <th className={clsx("whitespace-nowrap border-b border-border bg-panel px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted", className)}>{children}</th>;
}

export function Td({ children, className, colSpan }: { children?: ReactNode; className?: string; colSpan?: number }) {
  return (
    <td colSpan={colSpan} className={clsx("border-b border-border/60 px-3 py-2 align-middle", className)}>
      {children}
    </td>
  );
}
