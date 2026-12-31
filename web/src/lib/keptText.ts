import { useCallback, useEffect, useState } from "react";
import { parseQuery, quote } from "./listQuery";

/** rulesOnly is a search text without its plain words. */
export function rulesOnly(text: string, keys: readonly string[]): string {
  return parseQuery(text, keys.map((key) => ({ key }))).rules.map((r) => r.key + r.op + r.any.map((g) => g.map(quote).join(";")).join(",")).join(" ");
}

/**
 * useKeptText is a list's search text whose filters are remembered in this
 * browser and come back on the next visit, unless the address has its own;
 * the words typed are not. old gives what was remembered some other way.
 */
export function useKeptText({ keys, storageKey, text, setText, own, old }: { keys: readonly string[]; storageKey: string; text: string; setText: (s: string) => void; /** own: the address says what to look for */ own: boolean; old?: () => string }): [string, (s: string) => void] {
  const [kept, setKept] = useState(() => {
    try {
      return localStorage.getItem(storageKey) ?? old?.() ?? "";
    } catch {
      return "";
    }
  });
  // the address follows a moment later; until then the new text counts, so
  // that two quick picks both hold
  const [ahead, setAhead] = useState<string>();
  useEffect(() => setAhead(undefined), [text]);
  const set = useCallback((next: string) => {
    const rules = rulesOnly(next, keys);
    setKept(rules);
    setAhead(next);
    try {
      localStorage.setItem(storageKey, rules);
    } catch {
      /* private mode */
    }
    setText(next);
  }, [keys, setText, storageKey]);
  return [ahead ?? (own ? text : kept), set];
}
