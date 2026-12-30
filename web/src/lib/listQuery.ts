// The filter language every list's search bar speaks: words, and rules like
// status=failed chapter>24 chapter!=28 genre=action;drama. The server's
// lists read the same text (internal/listquery), so keep the two in step:
// both run the cases in listQuery.cases.json.

import { t } from "./i18n/core";

export type FilterOption = { value: string; label: string; /** send is what the server is asked for, when that is not the value */ send?: string };

export type FilterField<T = unknown> = {
  /** key is the word typed before the sign: "status" in status=failed */
  key: string;
  label: string;
  /**
   * number, size (20mb, 1.5gb) and days (how many days ago) compare as
   * numbers; choice is one of the options; text matches a part of the value.
   */
  kind: "choice" | "text" | "number" | "size" | "days";
  options?: FilterOption[];
  /** multi: a row can have several of the values at once, so "all of" makes sense */
  multi?: boolean;
  /** hint shows in the panel's text field, like ">2 <5" */
  hint?: string;
  /** get is the row's value, for lists filtered in the browser */
  get?: (row: T) => string | number | readonly string[] | null | undefined;
};

export type Op = "=" | "!=" | "<" | ">" | "<=" | ">=";
/** Rule holds its values as groups: any group will do, and a group needs all of its values. */
export type Rule = { key: string; op: Op; any: string[][] };

export const isNumeric = (f: Pick<FilterField, "kind">) => f.kind === "number" || f.kind === "size" || f.kind === "days";

const tokenRe = () => /([^\s<>=!"]+)(<=|>=|!=|=|<|>)((?:"[^"]*"?|[^\s"])*)/g;

/** splitValues reads a rule's values: a comma is "or", a semicolon "and", quotes keep both. */
function splitValues(raw: string): string[][] {
  const any: string[][] = [[""]];
  let quoted = false;
  for (const c of raw) {
    const group = any[any.length - 1];
    if (c === '"') quoted = !quoted;
    else if (c === "," && !quoted) any.push([""]);
    else if (c === ";" && !quoted) group.push("");
    else group[group.length - 1] += c;
  }
  return any.map((g) => g.map((v) => v.trim()).filter(Boolean)).filter((g) => g.length > 0);
}

/** parseQuery reads the search text into rules and the plain words left over. Unknown names stay words; a rule without a value yet says nothing. */
export function parseQuery(text: string, fields: readonly Pick<FilterField, "key">[]): { rules: Rule[]; words: string } {
  const rules: Rule[] = [];
  const words = text
    .replace(tokenRe(), (all: string, key: string, op: Op, raw: string) => {
      const field = fields.find((f) => f.key === key.toLowerCase());
      if (!field) return all;
      const any = splitValues(raw);
      if (any.length) rules.push({ key: field.key, op, any });
      return " ";
    })
    .replace(/\s+/g, " ")
    .trim();
  return { rules, words };
}

const units: Record<string, number> = { kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3, tb: 1024 ** 4 };

/** toNumber reads 24, 24.5, 1.5gb; NaN when it is not a number. A size without a unit is megabytes. */
export function toNumber(text: string, kind: FilterField["kind"]): number {
  const m = text.toLowerCase().match(/^#?(-?\d+(?:\.\d*)?|-?\.\d+)\s*(kb|mb|gb|tb|d)?$/);
  if (!m) return NaN;
  const n = Number(m[1]);
  return kind === "size" ? n * (units[m[2]] ?? units.mb) : n;
}

function compare(a: number, op: Op, b: number) {
  return op === "<" ? a < b : op === ">" ? a > b : op === "<=" ? a <= b : op === ">=" ? a >= b : a === b;
}

/** matches says whether a value passes a rule. An empty value passes only "is not". */
export function matches(rule: Rule, field: Pick<FilterField, "kind">, value: string | number | readonly string[] | null | undefined): boolean {
  const negative = rule.op === "!=";
  if (value === null || value === undefined || value === "") return negative;
  const list = (Array.isArray(value) ? value : [value]) as (string | number)[];
  const one = (want: string) =>
    isNumeric(field)
      ? list.some((v) => compare(Number(v), negative ? "=" : rule.op, toNumber(want, field.kind)))
      : list.some((v) => {
          const have = String(v).toLowerCase();
          return field.kind === "text" ? have.includes(want.toLowerCase()) : have === want.toLowerCase();
        });
  const hit = rule.any.some((group) => group.every(one));
  return negative ? !hit : hit;
}

/** filterRows keeps the rows that pass every rule and contain every word. */
export function filterRows<T>(rows: readonly T[], text: string, fields: readonly FilterField<T>[], haystack: (row: T) => string): T[] {
  const { rules, words } = parseQuery(text, fields);
  const wanted = words.toLowerCase().split(" ").filter(Boolean);
  if (!rules.length && !wanted.length) return [...rows];
  const byKey = new Map(fields.map((f) => [f.key, f]));
  return rows.filter((row) => {
    const hay = wanted.length ? haystack(row).toLowerCase() : "";
    return wanted.every((w) => hay.includes(w)) && rules.every((r) => matches(r, byKey.get(r.key)!, byKey.get(r.key)!.get?.(row)));
  });
}

export const quote = (v: string) => (/[\s,;]/.test(v) ? `"${v}"` : v);

/** setRules replaces everything typed about one field with expr ("=failed", ">2 <5" as two rules), keeping the rest of the text. */
export function setRules(text: string, key: string, exprs: readonly string[]): string {
  const rest = text
    .replace(tokenRe(), (all: string, k: string) => (k.toLowerCase() === key ? "" : all))
    .replace(/\s+/g, " ")
    .trim();
  return [rest, ...exprs.map((e) => key + e)].filter(Boolean).join(" ");
}

export const joinValues = (values: readonly string[], all: boolean) => (values.length ? [`=${values.map(quote).join(all ? ";" : ",")}`] : []);

/** readNumbers turns the panel's number field into rules: ">2 <5 !=3", and a bare number means exactly that one. */
export function readNumbers(text: string): string[] {
  return [...text.toLowerCase().matchAll(/(<=|>=|!=|=|<|>)?\s*(\d+(?:\.\d+)?)\s*(kb|mb|gb|tb)?/g)].map((m) => (m[1] ?? "=") + m[2] + (m[3] ?? ""));
}

/** showNumbers is the reverse: a field's rules as the panel's text field has them. */
export const showNumbers = (rules: readonly Rule[]) => rules.map((r) => r.op + r.any.map((g) => g.join(";")).join(",")).join(" ");

/** serverQuery is the text the server gets: the same, with the values it knows things by. */
export function serverQuery(text: string, fields: readonly FilterField<never>[]): string {
  const { rules, words } = parseQuery(text, fields);
  const out = rules.map((r) => {
    const options = fields.find((f) => f.key === r.key)?.options;
    const send = (v: string) => {
      const o = options?.find((x) => x.value.toLowerCase() === v.toLowerCase() || x.label.toLowerCase() === v.toLowerCase());
      return quote(o ? o.send ?? o.value : v);
    };
    return r.key + r.op + r.any.map((g) => g.map(send).join(";")).join(",");
  });
  return [...out, words].filter(Boolean).join(" ");
}

export type Suggestion = { show: string; note?: string; next: string };

const starts = (text: string, part: string) => text.toLowerCase().startsWith(part);
const startsWord = (text: string, part: string) => text.toLowerCase().split(/[\s-]+/).some((_, i, all) => all.slice(i).join(" ").startsWith(part));
/** bestFirst puts what starts with part before what only contains it. */
const bestFirst = <T>(items: T[], part: string, texts: (item: T) => string[]) =>
  [...items].sort((x, y) => Number(texts(y).some((s) => starts(s, part))) - Number(texts(x).some((s) => starts(s, part))));

/**
 * suggest completes the word being typed at the end: field names, the values
 * a plain word could mean (romance: genre=Romance), the signs of a number
 * field, and after a sign the field's values.
 */
export function suggest(text: string, fields: readonly FilterField<never>[], sampleOf: (f: FilterField<never>) => string): Suggestion[] {
  const word = text.match(/(?:[^\s"]|"[^"]*"?)*$/)?.[0] ?? "";
  const before = text.slice(0, text.length - word.length);
  const m = word.match(/^([^<>=!]+)(<=|>=|!=|=|<|>)(.*)$/);
  if (!m) {
    const w = word.toLowerCase();
    const numeric = fields.find((f) => f.key === w && isNumeric(f));
    const signs = numeric ? ([[">", t("more than")], ["<", t("less than")], ["=", t("exactly")]] as const).map(([op, note]) => ({ show: w + op, note, next: before + w + op })) : [];
    const names = bestFirst(fields.filter((f) => f !== numeric && (!w || starts(f.key, w) || starts(f.label, w) || (w.length > 1 && (f.key.includes(w) || f.label.toLowerCase().includes(w))))), w, (f) => [f.key, f.label])
      .map((f) => ({ show: f.key + (isNumeric(f) ? " <  >  =" : "="), note: sampleOf(f), next: before + f.key + (isNumeric(f) ? "" : "=") }));
    const values = w.length < 2 ? [] : fields.flatMap((f) =>
      (f.options ?? [])
        .filter((o) => o.value !== "yes" && o.value !== "no" && (startsWord(o.value, w) || startsWord(o.label, w)))
        .slice(0, 5)
        .map((o) => ({ show: `${f.key}=${quote(o.value)}`, note: `${f.label}: ${o.label}`, next: `${before}${f.key}=${quote(o.value)} ` })));
    return [...signs, ...names, ...values.slice(0, 10)];
  }
  const field = fields.find((f) => f.key === m[1].toLowerCase());
  if (!field?.options) return [];
  const cut = Math.max(m[3].lastIndexOf(","), m[3].lastIndexOf(";")) + 1;
  const kept = m[3].slice(0, cut);
  const had = splitValues(kept).flat().map((v) => v.toLowerCase());
  const part = m[3].slice(cut).replace(/"/g, "").toLowerCase();
  const found = field.options.filter((o) => !had.includes(o.value.toLowerCase()) && (o.value.toLowerCase().includes(part) || o.label.toLowerCase().includes(part)));
  if (found.length === 1 && found[0].value.toLowerCase() === part) return [];
  return bestFirst(found, part, (o) => [o.value, o.label]).slice(0, 100).map((o) => {
    const expr = field.key + m[2] + kept + quote(o.value);
    return { show: expr, note: o.label.toLowerCase() === o.value.toLowerCase() ? undefined : o.label, next: `${before}${expr} ` };
  });
}

/** daysAgo is a time as a "days" filter compares it. */
export const daysAgo = (at: string) => (Date.now() - Date.parse(at)) / 86_400_000;

/** distinct are the options of a choice filter made from the rows' own values. */
export const distinct = (values: string[]): FilterOption[] => [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b)).map((value) => ({ value, label: value }));
