import { useCallback, useSyncExternalStore } from "react";

/** useMedia says whether a CSS media query matches, and follows it. */
export function useMedia(query: string): boolean {
  const subscribe = useCallback((changed: () => void) => {
    const m = window.matchMedia(query);
    m.addEventListener("change", changed);
    return () => m.removeEventListener("change", changed);
  }, [query]);
  return useSyncExternalStore(subscribe, () => window.matchMedia(query).matches);
}
