import { useEffect, useId, useRef, useState } from "react";
import clsx from "clsx";
import { ChevronDown, Lock } from "lucide-react";
import type { S } from "../api/client";
import { useRootFolders } from "../api/queries";
import { t } from "../lib/i18n/core";
import { languageName } from "../lib/format";

type Choice = S["LibraryChoice"];

/**
 * LibraryPicker chooses the library a new edition goes to, as cards: the
 * libraries that take its language, then the ones that don't, greyed out.
 * With a single library it only says where the title goes.
 */
export function LibraryPicker({ lang, choices, value, onChange }: { lang: string; choices: Choice[]; value: number | undefined; onChange: (id: number) => void }) {
  const { data: roots } = useRootFolders();
  const group = useId();
  const others = (roots ?? []).filter((r) => !choices.some((c) => c.id === r.id));
  const restricted = new Set((roots ?? []).filter((r) => r.restricted).map((r) => r.id));
  if (choices.length === 1 && others.length === 0) return <span className="truncate font-mono text-xs text-muted">{choices[0].folder}</span>;
  return (
    <fieldset className="grid w-full gap-2 sm:grid-cols-2 lg:grid-cols-3">
      <legend className="sr-only">{t("Library")}</legend>
      {choices.map((c) => (
        <label key={c.id} className={clsx("flex cursor-pointer items-start gap-2.5 rounded-lg border p-2.5", value === c.id ? "border-accent bg-accent/10" : "border-border")}>
          <input type="radio" name={group} className="mt-0.5 size-4 accent-accent" checked={value === c.id} onChange={() => onChange(c.id)} />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5 font-semibold">
              {c.name}
              {restricted.has(c.id) && <Lock aria-label={t("Only listed groups and users see it")} className="size-3.5 text-muted" />}
            </span>
            <span className="block truncate font-mono text-xs text-muted">{c.folder}</span>
          </span>
        </label>
      ))}
      {others.map((r) => (
        <label key={r.id} className="flex items-start gap-2.5 rounded-lg border border-border p-2.5 opacity-55">
          <input type="radio" name={group} className="mt-0.5 size-4" disabled />
          <span className="min-w-0 flex-1">
            <span className="block font-semibold">{r.name}</span>
            <span className="block text-xs text-muted">
              {t("Takes {languages} only", { languages: r.languages.map(languageName).join(", ") })}
            </span>
          </span>
        </label>
      ))}
      {lang && choices.length === 0 && <span className="text-xs text-warn">{t("No library takes {language} titles yet.", { language: languageName(lang) })}</span>}
    </fieldset>
  );
}

type Root = S["RootFolderResource"];

/** libraryLine says what a library takes and who sees it, in one line. */
function libraryLine(r: Root): string {
  const langs = r.languages.length ? r.languages.map(languageName).join(", ") : t("Any language");
  return r.restricted ? langs : `${langs} · ${t("Everyone")}`;
}

/**
 * LibraryCards chooses any library as cards, for picks that have no one
 * language (an import). inherit, when given, is a first card for "use the
 * library above", worth 0.
 */
export function LibraryCards({ value, onChange, inherit, compact, disabled }: { value: number; onChange: (id: number) => void; inherit?: { label: string; detail: string }; compact?: boolean; disabled?: boolean }) {
  const { data: roots } = useRootFolders();
  const group = useId();
  const card = (key: number, title: string, detail: string, locked: boolean) => (
    <label key={key} className={clsx("flex items-start gap-2.5 rounded-lg border p-2.5", disabled ? "opacity-55" : "cursor-pointer", value === key ? "border-accent bg-accent/10" : "border-border")}>
      <input type="radio" name={group} className="mt-0.5 size-4 accent-accent" disabled={disabled} checked={value === key} onChange={() => onChange(key)} />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5 font-semibold">
          {title}
          {locked && <Lock aria-label={t("Only listed groups and users see it")} className="size-3.5 text-muted" />}
        </span>
        <span className="block truncate text-xs text-muted">{detail}</span>
      </span>
    </label>
  );
  return (
    <fieldset className={clsx("grid w-full gap-2", !compact && "sm:grid-cols-2 lg:grid-cols-3")}>
      <legend className="sr-only">{t("Library")}</legend>
      {inherit && card(0, inherit.label, inherit.detail, false)}
      {(roots ?? []).map((r) => card(r.id, r.name, libraryLine(r), r.restricted))}
    </fieldset>
  );
}

/**
 * LibraryButton is a small button naming the chosen library that opens
 * LibraryCards in a popover, for a row among others (an import's lists).
 */
export function LibraryButton({ value, onChange, inherit, disabled }: { value: number; onChange: (id: number) => void; inherit: { label: string; detail: string }; disabled?: boolean }) {
  const { data: roots } = useRootFolders();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", outside);
    ref.current?.addEventListener("keydown", esc);
    const el = ref.current;
    return () => {
      document.removeEventListener("pointerdown", outside);
      el?.removeEventListener("keydown", esc);
    };
  }, [open]);
  const chosen = (roots ?? []).find((r) => r.id === value);
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className={clsx("flex h-10 max-w-full items-center gap-2 rounded-md border bg-bg px-3 text-sm disabled:opacity-55", open ? "border-accent" : "border-border")}
      >
        <span className="text-muted">{t("Library")}:</span>
        <span className="truncate">{chosen ? chosen.name : `${inherit.label} (${inherit.detail})`}</span>
        <ChevronDown aria-hidden className="size-3.5 shrink-0 text-muted" />
      </button>
      {open && (
        <div role="dialog" aria-label={t("Library")} className="absolute left-0 z-30 mt-1 w-[min(22rem,calc(100vw-2rem))] rounded-lg border border-border bg-panel-2 p-2 shadow-xl">
          <LibraryCards
            compact
            inherit={inherit}
            value={chosen ? value : 0}
            onChange={(id) => {
              onChange(id);
              setOpen(false);
            }}
          />
        </div>
      )}
    </div>
  );
}
