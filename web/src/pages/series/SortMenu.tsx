import { getLocale, t } from "../../lib/i18n/core";
import { useState } from "react";
import { Chip } from "../../components/ui";
import { Fold, SortFold } from "../../components/list/filters";
import { SortButton } from "../../components/list/settings";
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
  const named = namedScores(providers, score);
  const heading = "text-xs font-semibold text-muted";
  return (
    <SortButton
      options={offeredSorts(requests).map((s) => ({ id: s, label: sortLabel(s) }))}
      now={sort}
      down={order === "desc"}
      pick={(s) => onSort(s as Sort, s !== sort ? "" : order === "desc" ? "asc" : "desc")}
      text={sort === "rating" && picked && picked !== "average" ? `${sortLabel(sort)}: ${providerName(picked)}` : undefined}
      title={t("Sort and rating")}
      width="w-140"
    >
      {(choices) => (
          <div className="flex">
            {choices}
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
      )}
    </SortButton>
  );
}
