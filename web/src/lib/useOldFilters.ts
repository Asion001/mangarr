import { useEffect } from "react";
import { useSearchParams } from "react-router";
import { joinValues, setRules } from "./listQuery";

/**
 * useOldFilters turns the parameters older links filter by (?status=failed)
 * into search text. rule says which rule a parameter's value becomes: its
 * field and the text after it, or undefined while that isn't known yet.
 */
export function useOldFilters(names: readonly string[], rule: (name: string, value: string) => [field: string, typed: string[]] | undefined = (name, value) => [name, joinValues(value.split(",").filter(Boolean), false)]) {
  const [params, setParams] = useSearchParams();
  useEffect(() => {
    const old = names.flatMap((name) => {
      const value = params.get(name);
      const typed = value === null ? undefined : rule(name, value);
      return typed ? [{ name, typed }] : [];
    });
    if (!old.length) return;
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      let q = next.get("q") ?? "";
      for (const { name, typed } of old) {
        q = setRules(q, ...typed);
        next.delete(name);
      }
      if (q) next.set("q", q);
      return next;
    }, { replace: true });
  });
}
