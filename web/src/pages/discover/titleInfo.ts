import { useEffect, useState } from "react";
import { api, unwrap, type S } from "../../api/client";

export type TitleInfo = S["DiscoverTitleInfo"];
type SourceItem = S["DiscoverSourceItem"];

const FIRST_ASK = 1_000;
const ASK_EVERY = 4_000;
const ASK_AFTER_ERROR = 20_000;

/**
 * useTitleInfo gives popular titles their score and facts. The server looks
 * new titles up in the background after it lists them, so this asks again
 * for the ones still pending until each is found or given up on.
 */
export function useTitleInfo(items: SourceItem[]) {
  // null: looked up, and no provider has it
  const [found, setFound] = useState<Record<string, TitleInfo | null>>({});
  // the last titles listed are the first the server looks up
  const waiting = JSON.stringify(items.filter((i) => i.infoPending && !(i.title in found)).map((i) => i.title).slice(-100));
  useEffect(() => {
    const titles = JSON.parse(waiting) as string[];
    if (titles.length === 0) return;
    let timer = 0;
    let gone = false;
    const later = (ms: number) => {
      if (!gone) timer = window.setTimeout(() => void ask(), ms);
    };
    const ask = async () => {
      try {
        const res = await unwrap(api.POST("/api/v1/discover/info", { body: { titles } }));
        if (gone) return;
        const pending = new Set(res.pending ?? []);
        const done = titles.filter((title) => !pending.has(title));
        if (done.length === 0) return later(ASK_EVERY);
        // the titles left start a new round
        setFound((old) => ({ ...old, ...Object.fromEntries(done.map((title) => [title, res.items?.[title] ?? null])) }));
      } catch {
        later(ASK_AFTER_ERROR);
      }
    };
    later(Object.keys(found).length ? ASK_EVERY : FIRST_ASK);
    return () => {
      gone = true;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- found only picks the first delay
  }, [waiting]);
  return (item: SourceItem) => item.info ?? found[item.title];
}
