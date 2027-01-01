import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import clsx from "clsx";
import { ArrowDown, ArrowUp, ChevronRight, Search, SlidersHorizontal, X } from "lucide-react";
import { t } from "../../lib/i18n/core";
import { isNumeric, joinValues, parseQuery, quote, readNumbers, setRules, showNumbers, suggest, type FilterField, type Rule } from "../../lib/listQuery";
import { Button, Chip, IconButton, Input, Sheet } from "../ui";
import type { Device } from "../../lib/listView";

// A panel reads and writes the same text the search bar shows, so its rows'
// type doesn't matter here.
type Field = FilterField<never>;

const usualHint = (f: Field) => f.hint ?? (f.kind === "size" ? ">20mb <1gb" : f.kind === "days" ? "<7" : ">2 <5");

/** sample shows how a field is typed, in the suggestions. */
const sample = (f: Field) => `${f.label}: ${f.key}${isNumeric(f) ? usualHint(f).split(" ")[0] : `=${f.options?.[0] ? quote(f.options[0].value) : "…"}`}`;

function said(f: Field, rules: Rule[]): string {
  if (isNumeric(f)) return showNumbers(rules);
  const label = (v: string) => f.options?.find((o) => o.value.toLowerCase() === v.toLowerCase())?.label ?? v;
  return rules.map((r) => (r.op === "!=" ? t("not {value}", { value: r.any.map((g) => g.map(label).join(" + ")).join(", ") }) : r.any.map((g) => g.map(label).join(" + ")).join(", "))).join(", ");
}

/** Fold is one row of a filter panel: its name and what is chosen, opening in place. */
export function Fold({ label, value, set, open, onOpen, large, id, children }: { label: string; value: ReactNode; /** set: the value isn't the usual one */ set: boolean; open: boolean; onOpen: () => void; large?: boolean; id?: string; children: ReactNode }) {
  return (
    <div>
      <button type="button" aria-expanded={open} aria-controls={id} onClick={onOpen} className={clsx("flex w-full items-center gap-2 text-left font-semibold", large ? "min-h-12 text-sm" : "min-h-10.5 text-sm")}>
        <span className="shrink-0">{label}</span>
        <span className={clsx("min-w-0 flex-1 truncate text-right font-normal", large ? "text-sm" : "text-xs", set ? "text-accent-2" : "text-muted")}>{value}</span>
        <ChevronRight className={clsx("size-4 shrink-0 text-muted transition-transform", open && "rotate-90")} />
      </button>
      {open && <div id={id} className={clsx("flex flex-wrap pb-4", large ? "gap-2" : "gap-1.5")}>{children}</div>}
    </div>
  );
}

/** SortFold is what a phone's list is ordered by, over its filters. Pressing the chosen one again turns the order around. */
export function SortFold({ options, now, down, usual, pick }: { options: { id: string; label: string; /** fixed: it goes one way only */ fixed?: boolean }[]; now: string; down: boolean; /** usual: this is the list's own order */ usual?: boolean; pick: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const Arrow = down ? ArrowDown : ArrowUp;
  const arrow = <Arrow role="img" aria-label={down ? t("Descending") : t("Ascending")} className="inline size-4 shrink-0" />;
  // the list's own order has no direction to turn
  const turns = now !== "" && !options.find((o) => o.id === now)?.fixed;
  return (
    <Fold large id={id} label={t("Sort by")} set={!usual} open={open} onOpen={() => setOpen(!open)} value={<>{options.find((o) => o.id === now)?.label}{turns && <> {arrow}</>}</>}>
      {options.map((o) => <Chip key={o.id} size="sheet" on={o.id === now} onClick={() => pick(o.id)}><span className="inline-flex items-center gap-1.5">{o.label}{o.id === now && turns && arrow}</span></Chip>)}
      {options.some((o) => o.id && !o.fixed) && <p className="w-full pt-1 text-xs text-muted">{t("Tap the chosen one again to turn it around.")}</p>}
    </Fold>
  );
}

/** manyOptions is how many choices a filter shows before it gets a search and a scrolling list of its own. */
const manyOptions = 20;

/** FilterFields is every filter of a list, each opening in place. */
function FilterFields({ fields, common, text, setText, large }: { fields: Field[]; common: number; text: string; setText: (s: string) => void; large?: boolean }) {
  const { rules } = parseQuery(text, fields);
  const [open, setOpen] = useState<Record<string, boolean>>(() => Object.fromEntries(rules.map((r) => [r.key, true])));
  const [all, setAll] = useState<Record<string, boolean>>({});
  const [typed, setTyped] = useState<Record<string, string>>({});
  const pickedOf = (key: string) => {
    const rule = rules.find((r) => r.key === key);
    return rule?.op === "=" ? rule.any.flat() : [];
  };
  // the choices a long list starts with: those picked when it opened or its
  // search last changed, so picking one while scrolling leaves it in place
  const [first, setFirst] = useState<Record<string, string[]>>(() => Object.fromEntries(rules.map((r) => [r.key, pickedOf(r.key)])));
  const [more, setMore] = useState(false);
  const id = useId();
  const shown = more ? fields : fields.filter((f, i) => i < common || rules.some((r) => r.key === f.key));
  const pill = (on: boolean) => clsx("shrink-0 rounded-full border font-medium", large ? "h-9 px-3 text-sm" : "h-7 px-3 text-xs", on ? "border-accent bg-accent/15 text-fg" : "border-border text-muted hover:text-fg");
  return (
    <div className="divide-y divide-border">
      {shown.map((f) => {
        const mine = rules.filter((r) => r.key === f.key);
        const isOpen = !!open[f.key];
        const picked = pickedOf(f.key);
        const together = mine[0]?.any.some((g) => g.length > 1) || !!all[f.key];
        const write = (values: string[], every: boolean) => setText(setRules(text, f.key, joinValues(values, every)));
        const now = showNumbers(mine);
        const draft = typed[f.key] ?? "";
        const long = (f.options?.length ?? 0) > manyOptions;
        const has = (list: string[], value: string) => list.some((v) => v.toLowerCase() === value.toLowerCase());
        const chosen = (value: string) => has(picked, value);
        const find = draft.trim().toLowerCase();
        const leads = (value: string) => has(first[f.key] ?? [], value);
        const choices = long
          ? [...f.options!.filter((o) => leads(o.value)), ...f.options!.filter((o) => !leads(o.value) && (!find || o.label.toLowerCase().includes(find) || o.value.toLowerCase().includes(find)))]
          : f.options ?? [];
        const buttons = choices.map((o) => {
          const on = chosen(o.value);
          return <button key={o.value} type="button" aria-pressed={on} className={pill(on)} onClick={() => write(on ? picked.filter((v) => v.toLowerCase() !== o.value.toLowerCase()) : [...picked, o.value], together)}>{o.label}</button>;
        });
        const type = (value: string) => {
          setTyped({ ...typed, [f.key]: value });
          setText(setRules(text, f.key, isNumeric(f) ? readNumbers(value) : value.trim() ? joinValues([value.trim()], false) : []));
        };
        return (
          <Fold key={f.key} large={large} id={`${id}${f.key}`} label={f.label} set={mine.length > 0} value={mine.length ? said(f, mine) : isOpen ? "" : t("Any")} open={isOpen} onOpen={() => { setOpen({ ...open, [f.key]: !isOpen }); setFirst({ ...first, [f.key]: picked }); }}>
                {f.options ? (
                  <>
                    {f.multi && (
                      <div role="radiogroup" aria-label={t("How several choices of {name} count", { name: f.label })} className="flex w-full gap-1.5 pb-1">
                        {[false, true].map((every) => (
                          <button key={String(every)} type="button" role="radio" aria-checked={together === every} className={clsx(pill(together === every), "flex-1 rounded-md!")} onClick={() => { setAll({ ...all, [f.key]: every }); if (picked.length) write(picked, every); }}>{every ? t("All of these") : t("Any of these")}</button>
                        ))}
                      </div>
                    )}
                    {long && <Input type="search" aria-label={t("Find in {name}", { name: f.label })} placeholder={t("Search")} value={draft} onChange={(e) => { setTyped({ ...typed, [f.key]: e.target.value }); setFirst({ ...first, [f.key]: picked }); }} className={clsx("mb-1", large && "h-10 text-base")} />}
                    <button type="button" aria-pressed={!mine.length} className={pill(!mine.length)} onClick={() => write([], false)}>{t("Any")}</button>
                    {long ? (
                      // keyed by the search, so each new one starts at the top
                      <div key={find} role="group" aria-label={f.label} tabIndex={0} className={clsx("flex w-full flex-wrap content-start overflow-y-auto rounded-md border border-border p-2", large ? "max-h-[50dvh] gap-2" : "max-h-72 gap-1.5")}>
                        {buttons}
                        {choices.length === 0 && <span className="text-xs text-muted">{t("Nothing found")}</span>}
                      </div>
                    ) : buttons}
                  </>
                ) : (
                  <Input
                    aria-label={f.label}
                    value={isNumeric(f) ? (readNumbers(draft).join(" ") === now ? draft : now) : mine[0]?.any[0]?.[0] === draft.trim() ? draft : mine[0]?.any[0]?.[0] ?? ""}
                    placeholder={isNumeric(f) ? usualHint(f) : f.hint}
                    onChange={(e) => type(e.target.value)}
                    className={large ? "h-10 text-base" : undefined}
                  />
                )}
          </Fold>
        );
      })}
      {fields.length > common && (
        <div className="py-2.5">
          <button type="button" className={clsx("text-accent-2 hover:underline", large ? "min-h-10 text-sm" : "text-xs")} onClick={() => setMore(!more)}>{more ? t("Fewer filters") : t("{count} more filters", { count: fields.length - shown.length })}</button>
        </div>
      )}
    </div>
  );
}

/**
 * FilterPanel is the filters by hand: beside the list on a computer, over it
 * on a tablet, the whole screen on a phone.
 */
export function FilterPanel({ device, onClose, found, sorting, ...rest }: { device: Device; /** sorting stands over the filters on a phone, which has no button for it */ sorting?: ReactNode; onClose: () => void; /** found says how many rows are left */ found: string; fields: Field[]; common: number; text: string; setText: (s: string) => void }) {
  if (device === "phone") {
    return (
      <Sheet full title={sorting ? t("Sort and filter") : t("Filters")} onClose={onClose} footer={<><Button className="h-10!" onClick={() => rest.setText("")}>{t("Clear all")}</Button><Button className="h-10!" variant="primary" onClick={onClose}>{t("Show {what}", { what: found })}</Button></>}>
        {sorting && <div className="divide-y divide-border border-b border-border">{sorting}</div>}
        <FilterFields {...rest} large />
      </Sheet>
    );
  }
  const panel = (
    <aside aria-label={t("Filters")} className={clsx("flex flex-col overflow-hidden border-border bg-panel", device === "tablet" ? "fixed inset-y-0 right-0 z-40 w-80 border-l shadow-2xl" : "w-60 shrink-0 self-start rounded-lg border max-h-full")}>
      <div className="flex shrink-0 items-center justify-between border-b border-border py-1.5 pl-4 pr-2">
        <h2 className="text-sm font-semibold">{t("Filters")}</h2>
        <IconButton title={t("Close")} onClick={onClose}><X className="size-4" /></IconButton>
      </div>
      <div className="min-h-0 overflow-y-auto px-4"><FilterFields {...rest} large={device === "tablet"} /></div>
    </aside>
  );
  if (device !== "tablet") return panel;
  return createPortal(<><div className="fixed inset-0 z-40 bg-black/40" onClick={onClose} />{panel}</>, document.body);
}

/** SearchBar finds rows by words and typed filters (status=failed chapter>24), with suggestions, and holds the Filters button. */
export function SearchBar({ fields, text, setText, placeholder, phone, found, open, onOpen, children }: {
  fields: Field[];
  text: string;
  setText: (s: string) => void;
  placeholder?: string;
  phone?: boolean;
  /** found says how many rows are left while searching */
  found?: string;
  open: boolean;
  onOpen: () => void;
  /** children stand after what was found, like Select all */
  children?: ReactNode;
}) {
  // what is typed shows at once; the list follows a moment later
  const [draft, setDraft] = useState(text);
  const sent = useRef(text);
  useEffect(() => {
    if (text !== sent.current) setDraft(text);
    sent.current = text;
  }, [text]);
  useEffect(() => {
    if (draft === sent.current) return;
    const timer = setTimeout(() => {
      sent.current = draft;
      setText(draft);
    }, 200);
    return () => clearTimeout(timer);
  }, [draft]);
  const [focused, setFocused] = useState(false);
  const [at, setAt] = useState(-1);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const list = focused && fields.length ? suggest(draft, fields, sample) : [];
  const take = (next: string) => {
    setDraft(next);
    setAt(-1);
    input.current?.focus();
  };
  const filtered = parseQuery(draft, fields).rules.length > 0;
  return (
    <div className="relative min-w-0 flex-1">
      <div className={clsx("flex items-center gap-1 rounded-lg border border-border bg-panel pr-1 focus-within:border-accent", phone ? "h-11 pl-3" : "h-10 pl-3")}>
        <Search aria-hidden className="size-4 shrink-0 text-muted" />
        <input
          ref={input}
          type="search"
          role="combobox"
          aria-expanded={list.length > 0}
          aria-controls={`${id}list`}
          aria-activedescendant={at >= 0 && at < list.length ? `${id}${at}` : undefined}
          aria-autocomplete="list"
          aria-label={t("Search")}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          value={draft}
          placeholder={placeholder ?? (fields.length ? t("Search, or type a filter like {example}", { example: `${fields[0].key}${isNumeric(fields[0]) ? ">2" : `=${fields[0].options?.[0] ? quote(fields[0].options[0].value) : "…"}`}` }) : t("Search"))}
          onChange={(e) => { setDraft(e.target.value); setAt(-1); }}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              if (!list.length) return;
              e.preventDefault();
              setAt((i) => (i + (e.key === "ArrowDown" ? 1 : -1) + list.length + (i < 0 && e.key === "ArrowUp" ? 1 : 0)) % list.length);
            } else if (e.key === "Tab" && !e.shiftKey && list.length > 0 && (at >= 0 || /\S$/.test(draft))) {
              // Tab finishes the word with the first suggestion, or the chosen one
              e.preventDefault();
              take(list[Math.max(at, 0)].next);
            } else if (e.key === "Enter") {
              if (at >= 0 && at < list.length) { e.preventDefault(); take(list[at].next); }
              else if (phone) input.current?.blur();
            } else if (e.key === "Escape" && (at >= 0 || draft)) {
              e.preventDefault();
              if (at >= 0) setAt(-1);
              else setDraft("");
            }
          }}
          className="h-full min-w-0 flex-1 bg-transparent px-2 text-sm text-fg outline-none placeholder:text-muted [&::-webkit-search-cancel-button]:hidden"
        />
        {draft && found && !phone && <span role="status" className="shrink-0 px-1 text-xs text-muted">{found}</span>}
        {draft && !phone && children}
        {draft && <button type="button" aria-label={t("Clear")} title={t("Clear")} onClick={() => take("")} className={clsx("inline-flex shrink-0 items-center justify-center rounded-md text-muted hover:text-fg", phone ? "size-11 -my-1" : "size-7")}><X className="size-4" /></button>}
        {fields.length > 0 && (
          <button type="button" aria-label={t("Filters")} aria-expanded={open} onClick={onOpen} className={clsx("inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md text-sm font-medium hover:bg-panel-2", phone ? "size-11 -my-1 -mr-1" : "h-8 bg-panel-2 px-2.5", filtered || open ? "text-accent-2" : "text-fg")}>
            <SlidersHorizontal className="size-4" />{!phone && t("Filters")}
          </button>
        )}
      </div>
      {list.length > 0 && (
        <div onMouseDown={(e) => e.preventDefault()} className="absolute inset-x-0 top-full z-30 mt-1 overflow-hidden rounded-lg border border-border bg-panel shadow-2xl">
          <ul id={`${id}list`} role="listbox" aria-label={t("Suggestions")} className="max-h-80 overflow-y-auto p-1">
            {list.map((s, i) => (
              <li key={s.show} id={`${id}${i}`} role="option" aria-selected={i === at} ref={i === at ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined} onClick={() => take(s.next)} className={clsx("flex cursor-pointer items-center gap-3 rounded-md px-2.5 text-sm hover:bg-panel-2", phone ? "min-h-11" : "min-h-8", i === at && "bg-panel-2")}>
                <span className="shrink-0 font-medium">{s.show}</span>
                {s.note && <span className="truncate text-muted">{s.note}</span>}
              </li>
            ))}
          </ul>
          <p className="border-t border-border px-3 py-2 text-xs text-muted">{fields.some((f) => f.multi) ? t("A comma means any of them, a semicolon all of them.") : t("Join as many as you like. A comma means either one.")}</p>
        </div>
      )}
    </div>
  );
}
