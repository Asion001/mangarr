import { getLocale, t } from "../../lib/i18n/core";
import { useRef, useState } from "react";
import clsx from "clsx";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { Panel } from "../../components/Panel";
import { Chip } from "../../components/ui";
import { useDevice } from "../../lib/listView";
import { sortLabel, sorts, type Order, type Sort } from "./librarySort";
import { providerName } from "./Ratings";

export const voteChoices = ["", "20", "100", "500", "1000"] as const;
export const votesNumber = (v: string) => new Intl.NumberFormat(getLocale()).format(Number(v));

/**
 * SortMenu picks the library's order, whose score it shows and sorts by, and
 * how many votes a title needs: a menu under its button, a sheet on phones and tablets.
 */
export function SortMenu({ sort, order, onSort, requests, score, picked, providers, onScore, minVotes, onMinVotes, hidden }: {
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
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const phone = useDevice() === "phone";
  const offered = sorts.filter((s) => s !== "requested" || requests);
  const named = [...new Set([...providers, ...(score !== "average" && score !== "off" && score ? [score] : [])])];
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
        className="inline-flex h-10 min-w-0 items-center justify-center gap-1.5 rounded-lg border border-border bg-panel-2 px-3 text-sm font-medium hover:bg-border max-md:size-11 max-md:border-transparent max-md:bg-transparent max-md:px-0"
      >
        <Arrow aria-hidden className="size-4 shrink-0 max-md:hidden" />
        <ArrowUpDown aria-hidden className="size-5 md:hidden" />
        <span className="truncate max-md:hidden">{text}</span>
      </button>
      {open && (
        <Panel title={t("Sort and rating")} anchor={ref} onClose={() => setOpen(false)} className="w-140 p-2">
          <div className={clsx("flex", phone && "flex-col")}>
            <div role="group" aria-label={t("Sort by")} className={clsx("flex", phone ? "flex-wrap gap-1.5 pb-4" : "w-48 shrink-0 flex-col")}>
              {offered.map((s) => {
                const on = s === sort;
                const pick = () => onSort(s, !on ? "" : order === "desc" ? "asc" : "desc");
                const says = <>{sortLabel(s)}{on && <Arrow role="img" aria-label={direction} className="size-4 text-accent-2" />}</>;
                return phone
                  ? <Chip key={s} on={on} onClick={pick}><span className="inline-flex items-center gap-1.5">{says}</span></Chip>
                  : <button key={s} type="button" aria-pressed={on} onClick={pick} className={clsx("inline-flex h-8.5 items-center justify-between rounded-md px-2.5 text-sm hover:bg-panel-2", on && "bg-panel-2")}>{says}</button>;
              })}
              <p className="w-full pt-2 text-xs text-muted sm:px-2.5">{t("Press the chosen one again to turn it around.")}</p>
            </div>
            <div className={clsx("flex min-w-0 flex-1 flex-col gap-4", !phone && "border-l border-border py-2 pl-4 pr-2")}>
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
