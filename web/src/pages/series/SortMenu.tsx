import { getLocale, t } from "../../lib/i18n/core";
import { useRef, useState } from "react";
import clsx from "clsx";
import { ArrowDown, ArrowUp } from "lucide-react";
import { Panel } from "../../components/Panel";
import { Chip } from "../../components/ui";
import { Fold, SortFold } from "../../components/list/filters";
import { sortLabel, sorts, type Order, type Sort } from "./librarySort";
import { providerName } from "./Ratings";

export const voteChoices = ["", "20", "100", "500", "1000"] as const;
export const votesNumber = (v: string) => new Intl.NumberFormat(getLocale()).format(Number(v));

type Props = {
  sort: Sort;
  order: Order;
  onSort: (sort: Sort, order: Order | "") => void;
  /** may sort by when a title was requested */
  requests: boolean;
  /** whose score shows now: "average", a provider, or "off" */
  score: string;
  /** the score this person picked; empty: the server's */
  picked: string;
  /** the providers that score any title */
  providers: string[];
  onScore: (v: string) => void;
  minVotes: string;
  onMinVotes: (v: string) => void;
  /** how many titles have too few votes */
  hidden: number;
};

const offeredSorts = (requests: boolean) => sorts.filter((s) => s !== "requested" || requests);
const namedScores = (providers: string[], score: string) => [...new Set([...providers, ...(score !== "average" && score !== "off" && score ? [score] : [])])];

/** SortFolds are the same choices as rows over a phone's filters, which has no sort button. */
export function SortFolds({ sort, order, onSort, requests, score, picked, providers, onScore, minVotes, onMinVotes, hidden }: Props) {
  const [open, setOpen] = useState("");
  const row = (id: string) => ({ large: true, open: open === id, onOpen: () => setOpen(open === id ? "" : id) });
  const named = namedScores(providers, score);
  return (
    <>
      <SortFold options={offeredSorts(requests).map((s) => ({ id: s, label: sortLabel(s) }))} now={sort} down={order === "desc"} usual={sort === "title" && order === "asc"} pick={(s) => onSort(s as Sort, s !== sort ? "" : order === "desc" ? "asc" : "desc")} />
      {named.length > 0 && (
        <Fold {...row("score")} label={t("Rating from")} set={!!picked} value={score === "average" ? t("Average") : providerName(score)}>
          {["average", ...named].map((p) => <Chip key={p} size="sheet" on={p === score} onClick={() => onScore(p === picked ? "" : p)}>{p === "average" ? t("Average") : providerName(p)}</Chip>)}
          {picked && picked !== "average" && <p className="w-full pt-1 text-xs text-muted">{t("Titles without a score on {name} come last.", { name: providerName(picked) })}</p>}
        </Fold>
      )}
      <Fold {...row("votes")} label={t("Minimum votes")} set={!!minVotes} value={minVotes ? votesNumber(minVotes) : t("Off")}>
        {voteChoices.map((v) => <Chip key={v} size="sheet" on={v === minVotes} onClick={() => onMinVotes(v)}>{v ? votesNumber(v) : t("Off")}</Chip>)}
        <p className="w-full pt-1 text-xs text-muted">{minVotes ? t("Hidden for too few votes: {count}", { count: hidden }) : t("Hides titles only a few people have rated.")}</p>
      </Fold>
    </>
  );
}

/**
 * SortMenu picks the library's order, whose score it shows and sorts by, and
 * how many votes a title needs, in a menu under its button.
 */
export function SortMenu({ sort, order, onSort, requests, score, picked, providers, onScore, minVotes, onMinVotes, hidden }: Props) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const offered = offeredSorts(requests);
  const named = namedScores(providers, score);
  const text = sort === "rating" && picked && picked !== "average" ? `${sortLabel(sort)}: ${providerName(picked)}` : sortLabel(sort);
  const direction = order === "desc" ? t("Descending") : t("Ascending");
  const Arrow = order === "desc" ? ArrowDown : ArrowUp;
  const heading = "text-xs font-semibold text-muted";
  return (
    <div ref={ref} className="relative flex min-w-0">
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${t("Sort")}: ${text}, ${direction}`}
        title={t("Sort")}
        onClick={() => setOpen(!open)}
        className="inline-flex h-10 min-w-0 items-center justify-center gap-1.5 rounded-lg border border-border bg-panel-2 px-3 text-sm font-medium hover:bg-border"
      >
        <Arrow aria-hidden className="size-4 shrink-0" />
        <span className="truncate">{text}</span>
      </button>
      {open && (
        <Panel title={t("Sort and rating")} anchor={ref} onClose={() => setOpen(false)} className="w-140 p-2">
          <div className="flex">
            <div role="group" aria-label={t("Sort by")} className="flex w-48 shrink-0 flex-col">
              {offered.map((s) => {
                const on = s === sort;
                const pick = () => onSort(s, !on ? "" : order === "desc" ? "asc" : "desc");
                const says = <>{sortLabel(s)}{on && <Arrow role="img" aria-label={direction} className="size-4 text-accent-2" />}</>;
                return <button key={s} type="button" aria-pressed={on} onClick={pick} className={clsx("inline-flex h-8.5 items-center justify-between rounded-md px-2.5 text-sm hover:bg-panel-2", on && "bg-panel-2")}>{says}</button>;
              })}
              <p className="w-full px-2.5 pt-2 text-xs text-muted">{t("Press the chosen one again to turn it around.")}</p>
            </div>
            <div className="flex min-w-0 flex-1 flex-col gap-4 border-l border-border py-2 pl-4 pr-2">
              {named.length > 0 && (
                <section className="flex flex-col gap-2">
                  <h3 className={heading}>{t("Rating from")}</h3>
                  <div role="group" aria-label={t("Rating from")} className="flex flex-wrap gap-1.5">
                    {["average", ...named].map((p) => (
                      // a second click on your own pick goes back to the server's
                      <Chip key={p} on={p === score} onClick={() => onScore(p === picked ? "" : p)}>{p === "average" ? t("Average") : providerName(p)}</Chip>
                    ))}
                  </div>
                  {picked && picked !== "average" && <p className="text-xs text-muted">{t("Titles without a score on {name} come last.", { name: providerName(picked) })}</p>}
                </section>
              )}
              <section className="flex flex-col gap-2">
                <h3 className={heading}>{t("Minimum votes")}</h3>
                <div role="group" aria-label={t("Minimum votes")} className="flex flex-wrap gap-1.5">
                  {voteChoices.map((v) => <Chip key={v} on={v === minVotes} onClick={() => onMinVotes(v)}>{v ? votesNumber(v) : t("Off")}</Chip>)}
                </div>
                <p className="text-xs text-muted">{minVotes ? t("Hidden for too few votes: {count}", { count: hidden }) : t("Hides titles only a few people have rated.")}</p>
              </section>
            </div>
          </div>
        </Panel>
      )}
    </div>
  );
}
