import { getLocale, t } from "../../lib/i18n/core";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import clsx from "clsx";
import { ArrowDown, ArrowUp, Check, ChevronDown, X } from "lucide-react";
import { IconButton } from "../../components/ui";
import { ChoiceChip } from "./ChoiceChip";
import { sortLabel, sorts, type Order, type Sort } from "./LibraryTable";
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
  const button = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("mousedown", outside);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("mousedown", outside);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  // under its button the menu stays inside the page, clear of the sidebar
  const menu = useRef<HTMLDivElement>(null);
  const [shift, setShift] = useState(0);
  useLayoutEffect(() => {
    if (!open || !menu.current || !window.matchMedia("(min-width: 1024px)").matches) return setShift(0);
    const page = ref.current?.closest("main")?.getBoundingClientRect().left ?? 0;
    setShift(Math.max(0, page + 8 - menu.current.getBoundingClientRect().left));
  }, [open]);
  const offered = sorts.filter((s) => s !== "requested" || requests);
  const named = [...new Set([...providers, ...(score !== "average" && score !== "off" && score ? [score] : [])])];
  const text = sort === "rating" && picked && picked !== "average" ? `${sortLabel(sort)}: ${providerName(picked)}` : sortLabel(sort);
  const direction = order === "desc" ? t("Descending") : t("Ascending");
  const heading = "text-xs font-semibold text-muted";
  return (
    <div ref={ref} className="relative flex min-w-0">
      <button
        ref={button}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${t("Sort")}: ${text}`}
        onClick={() => setOpen(!open)}
        className="inline-flex h-9 min-w-0 items-center gap-1.5 rounded-l-md border border-r-0 border-border bg-panel px-3 text-sm font-medium hover:bg-panel-2 max-sm:h-11"
      >
        <span className="text-muted max-sm:hidden">{t("Sort")}</span>
        <span className="truncate">{text}</span>
        <ChevronDown aria-hidden className="size-3.5 shrink-0 text-muted" />
      </button>
      <button
        type="button"
        aria-label={`${t("Sort direction")}: ${direction}`}
        title={direction}
        onClick={() => onSort(sort, order === "desc" ? "asc" : "desc")}
        className="inline-flex size-9 shrink-0 items-center justify-center rounded-r-md border border-border bg-panel hover:bg-panel-2 max-sm:size-11"
      >
        {order === "desc" ? <ArrowDown className="size-4" /> : <ArrowUp className="size-4" />}
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-40 bg-black/60 lg:hidden" aria-hidden onClick={() => setOpen(false)} />
          <div
            ref={menu}
            style={shift ? { transform: `translateX(${shift}px)` } : undefined}
            role="dialog"
            aria-labelledby={titleId}
            className={clsx(
              "z-50 border border-border bg-panel-2 text-fg shadow-xl",
              "fixed inset-x-0 bottom-0 max-h-[85dvh] overflow-y-auto overscroll-contain rounded-t-2xl px-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-2",
              "lg:absolute lg:inset-x-auto lg:bottom-auto lg:right-0 lg:top-full lg:mt-2 lg:flex lg:w-140 lg:max-w-[calc(100vw-2rem)] lg:rounded-xl lg:p-2",
            )}
          >
            <div className="flex items-center justify-between lg:hidden">
              <h2 id={titleId} className="text-lg font-semibold">{t("Sort and rating")}</h2>
              <IconButton title={t("Close")} className="size-11" onClick={() => setOpen(false)}><X className="size-5" /></IconButton>
            </div>
            <div role="group" aria-label={t("Sort by")} className="flex flex-wrap gap-1.5 max-lg:pb-4 lg:w-48 lg:shrink-0 lg:flex-col lg:flex-nowrap lg:gap-0">
              {offered.map((s) => (
                <button
                  key={s}
                  type="button"
                  aria-pressed={s === sort}
                  onClick={() => s !== sort && onSort(s, "")}
                  className={clsx(
                    "inline-flex items-center text-sm max-lg:min-h-11 max-lg:rounded-full max-lg:border max-lg:px-3.5 lg:h-8.5 lg:justify-between lg:rounded-md lg:px-2.5",
                    s === sort ? "max-lg:border-accent max-lg:bg-accent/15 max-lg:text-accent-2 lg:bg-border" : "max-lg:border-border max-lg:bg-bg lg:hover:bg-border",
                  )}
                >
                  {sortLabel(s)}
                  {s === sort && <Check aria-hidden className="size-4 text-accent-2 max-lg:hidden" />}
                </button>
              ))}
            </div>
            <div className="flex min-w-0 flex-1 flex-col gap-4 lg:border-l lg:border-border lg:py-2 lg:pl-4 lg:pr-2">
              {named.length > 0 && (
                <section className="flex flex-col gap-2">
                  <h3 className={heading}>{t("Rating from")}</h3>
                  <div role="group" aria-label={t("Rating from")} className="flex flex-wrap gap-1.5">
                    {["average", ...named].map((p) => (
                      // a second click on your own pick goes back to the server's
                      <ChoiceChip key={p} on={p === score} onClick={() => onScore(p === picked ? "" : p)}>{p === "average" ? t("Average") : providerName(p)}</ChoiceChip>
                    ))}
                  </div>
                  {picked && picked !== "average" && <p className="text-xs text-muted">{t("Titles without a score on {name} come last.", { name: providerName(picked) })}</p>}
                </section>
              )}
              <section className="flex flex-col gap-2">
                <h3 className={heading}>{t("Minimum votes")}</h3>
                <div role="group" aria-label={t("Minimum votes")} className="flex flex-wrap gap-1.5">
                  {voteChoices.map((v) => <ChoiceChip key={v} on={v === minVotes} onClick={() => onMinVotes(v)}>{v ? votesNumber(v) : t("Off")}</ChoiceChip>)}
                </div>
                <p className="text-xs text-muted">{minVotes ? t("Hidden for too few votes: {count}", { count: hidden }) : t("Hides titles only a few people have rated.")}</p>
              </section>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
