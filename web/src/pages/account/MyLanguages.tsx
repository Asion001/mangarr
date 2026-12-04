import { t as tr, t } from "../../lib/i18n/core";
import { useEffect, useId, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { ArrowDown, ArrowUp } from "lucide-react";
import { api, unwrap, type S } from "../../api/client";
import { Button, Card, ErrorBox, IconButton, Loading } from "../../components/ui";
import { languageName } from "../../lib/format";
import { useToast } from "../../lib/toast";

type Mine = S["MyLanguages"];

/**
 * LanguageOrder picks languages and their order: the picked ones first, in
 * order, then the others. None picked shows every language.
 */
function LanguageOrder({ available, value, onChange, label }: { available: string[]; value: string[]; onChange: (v: string[]) => void; label: string }) {
  const rest = available.filter((l) => !value.includes(l));
  const rows = [...value, ...rest];
  const move = (i: number, d: -1 | 1) => {
    const next = [...value];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    onChange(next);
  };
  if (rows.length === 0) return <p className="text-sm text-muted">{t("No titles here yet.")}</p>;
  return (
    <ol aria-label={label} className="rounded-lg border border-border">
      {rows.map((code, i) => {
        const on = value.includes(code);
        const name = languageName(code);
        return (
          <li key={code} className={clsx("flex items-center gap-3 px-3 py-1.5", i > 0 && "border-t border-border")}>
            <label className="flex min-h-10 flex-1 cursor-pointer items-center gap-2.5">
              <input type="checkbox" className="size-4 accent-accent" checked={on} onChange={(e) => onChange(e.target.checked ? [...value, code] : value.filter((x) => x !== code))} />
              {name}
            </label>
            <span className="text-xs text-muted">{on ? i + 1 : value.length ? t("hidden") : ""}</span>
            {on && i > 0 && (
              <IconButton title={tr("Move {language} up", { language: name })} onClick={() => move(i, -1)}>
                <ArrowUp className="size-4" />
              </IconButton>
            )}
            {on && i < value.length - 1 && (
              <IconButton title={tr("Move {language} down", { language: name })} onClick={() => move(i, 1)}>
                <ArrowDown className="size-4" />
              </IconButton>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/** MyLanguagesCard: the languages you read, in every library or per library. */
export function MyLanguagesCard() {
  const qc = useQueryClient();
  const toast = useToast();
  const { data, isLoading, error } = useQuery({ queryKey: ["me", "languages"], queryFn: () => unwrap(api.GET("/api/v1/me/languages")) });
  const [draft, setDraft] = useState<Mine | null>(null);
  const [saving, setSaving] = useState(false);
  const scope = useId();
  useEffect(() => {
    if (data && !draft) setDraft(data);
  }, [data, draft]);
  if (isLoading || (!draft && !error)) return <Loading />;
  if (error || !draft) return <ErrorBox error={error} />;
  // every language the libraries you see hold, most titles first
  const totals = new Map<string, number>();
  for (const lib of draft.libraries) for (const c of lib.available ?? []) totals.set(c.language, (totals.get(c.language) ?? 0) + c.titles);
  const all = [...totals.keys()].sort((a, b) => totals.get(b)! - totals.get(a)!);
  const dirty = JSON.stringify(draft) !== JSON.stringify(data);
  const save = async () => {
    setSaving(true);
    try {
      const saved = await unwrap(api.PUT("/api/v1/me/languages", { body: { perLibrary: draft.perLibrary, languages: draft.languages, libraries: draft.libraries.map((l) => ({ id: l.id, languages: l.languages })) } }));
      qc.setQueryData(["me", "languages"], saved);
      setDraft(saved);
      qc.invalidateQueries({ queryKey: ["series"] });
      toast.success(t("Saved"));
    } catch (e) {
      toast.fromError(e);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Card
      title={t("My languages")}
      actions={
        <Button size="sm" variant="primary" loading={saving} disabled={!dirty} onClick={() => void save()}>
          {t("Save")}
        </Button>
      }
    >
      <div className="flex flex-col gap-5">
        <p className="max-w-2xl text-sm text-muted">
          {t("Pick the languages you read, in order. Editions in other languages are hidden for you. The order is also how reading apps choose an edition, unless a device sets its own.")}
        </p>
        {draft.seesAll && <p className="text-sm text-warn">{t("You manage the library, so you still see every language. The order is used by your reading apps.")}</p>}
        <fieldset className="grid gap-2 sm:grid-cols-2">
          <legend className="sr-only">{t("Where they apply")}</legend>
          {[
            { value: false, label: t("Same in every library"), help: t("One list for everything you can see") },
            { value: true, label: t("Per library"), help: t("For example Japanese only in Webtoons") },
          ].map((o) => (
            <label key={String(o.value)} className={clsx("flex cursor-pointer items-start gap-2.5 rounded-lg border p-3", draft.perLibrary === o.value ? "border-accent bg-accent/10" : "border-border")}>
              <input type="radio" name={scope} className="mt-0.5 size-4 accent-accent" checked={draft.perLibrary === o.value} onChange={() => setDraft({ ...draft, perLibrary: o.value })} />
              <span>
                <span className="block font-semibold">{o.label}</span>
                <span className="text-xs text-muted">{o.help}</span>
              </span>
            </label>
          ))}
        </fieldset>
        {!draft.perLibrary ? (
          <section className="flex flex-col gap-2">
            <h3 className="font-semibold">{t("Languages, most wanted first")}</h3>
            <LanguageOrder label={t("Languages, most wanted first")} available={[...new Set([...draft.languages, ...all])]} value={draft.languages} onChange={(languages) => setDraft({ ...draft, languages })} />
          </section>
        ) : (
          draft.libraries.map((lib) => (
            <section key={lib.id} className="flex flex-col gap-2">
              <h3 className="font-semibold">{lib.name}</h3>
              <LanguageOrder
                label={lib.name ?? ""}
                available={[...new Set([...lib.languages, ...(lib.available ?? []).map((c) => c.language)])]}
                value={lib.languages}
                onChange={(languages) => setDraft({ ...draft, libraries: draft.libraries.map((l) => (l.id === lib.id ? { ...l, languages } : l)) })}
              />
            </section>
          ))
        )}
        <p className="text-xs text-muted">{t("Only languages your libraries hold and you're allowed to see are listed. With none ticked you see them all.")}</p>
      </div>
    </Card>
  );
}
