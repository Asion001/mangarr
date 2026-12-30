import { useEffect, useRef, useState } from "react";
import { t } from "../lib/i18n/core";
import { Chip } from "./ui";
import clsx from "clsx";
import { Check } from "lucide-react";

// mangarr orange first; each reads on both themes once accentVars adjusts it
export const accents = ["#e8663d", "#3b82f6", "#10b981", "#a855f7", "#e11d48", "#f59e0b"];

const accentNames = () => [t("Orange"), t("Blue"), t("Green"), t("Purple"), t("Red"), t("Amber")];

/** AnyColour is the system's colour picker. It reports the colour once the picker is done, not each one passed on the way. */
function AnyColour({ value, onChange }: { value: string; onChange: (hex: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const report = useRef(onChange);
  useEffect(() => {
    report.current = onChange;
  });
  // React's onChange fires while the colour is being dragged; the browser's own change event waits for the end
  useEffect(() => {
    const el = input.current;
    const done = () => {
      setDraft(null);
      report.current(el!.value);
    };
    el?.addEventListener("change", done);
    return () => el?.removeEventListener("change", done);
  }, []);
  const custom = !!value && !accents.includes(value.toLowerCase());
  return (
    <label className="flex items-center gap-2 text-sm text-muted">
      <input ref={input} type="color" aria-label={t("Any colour")} value={draft ?? (value || accents[0])} onChange={(e) => setDraft(e.target.value)} className={clsx("size-8 cursor-pointer rounded-full border border-border bg-transparent p-0 ring-offset-2 ring-offset-panel", custom && "ring-2 ring-fg")} />
      {t("Any colour")}
    </label>
  );
}

/**
 * AccentPicker chooses an accent colour: a few swatches, any colour, and
 * optionally "use the default" (the server's, for a person).
 */
export function AccentPicker({ value: raw, onChange, defaultLabel }: { value?: string; onChange: (hex: string) => void; defaultLabel: string }) {
  const value = raw ?? "";
  const names = accentNames();
  const swatch = (hex: string, i: number) => (
    <button
      key={hex}
      type="button"
      aria-label={names[i]}
      title={names[i]}
      aria-pressed={value.toLowerCase() === hex}
      onClick={() => onChange(hex)}
      className={clsx("flex size-8 items-center justify-center rounded-full ring-offset-2 ring-offset-panel", value.toLowerCase() === hex && "ring-2 ring-fg")}
      style={{ background: hex }}
    >
      {value.toLowerCase() === hex && <Check className="size-4 text-white" />}
    </button>
  );
  return (
    <div role="group" aria-label={t("Accent colour")} className="flex flex-wrap items-center gap-2.5">
      <Chip on={!value} onClick={() => onChange("")}>
        {defaultLabel}
      </Chip>
      {accents.map(swatch)}
      <AnyColour value={value} onChange={onChange} />
    </div>
  );
}

/** StartPageOptions are the pages mangarr can open on. */
export function StartPageOptions() {
  return (
    <>
      <option value="series">{t("Series")}</option>
      <option value="discover">{t("Discover")}</option>
      <option value="updates">{t("Updates")}</option>
      <option value="continue">{t("Continue reading")}</option>
    </>
  );
}
