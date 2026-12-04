import { useId } from "react";
import clsx from "clsx";
import { Lock } from "lucide-react";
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
