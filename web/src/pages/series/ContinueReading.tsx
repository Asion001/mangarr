import { t as tr, t } from "../../lib/i18n/core";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { BookOpen, EyeOff } from "lucide-react";
import { Link } from "react-router";
import { api, apiUrl, unwrap } from "../../api/client";
import { accountKey, readCopy, saveCopy } from "../../api/persist";
import { useAuthStatus } from "../../api/queries";
import { Cover } from "../../components/Cover";
import { Badge, Progress } from "../../components/ui";
import { relative } from "../../lib/format";
import { useDevice } from "../../lib/listView";
import { edgeRow } from "../../lib/scroll";
import { useToast } from "../../lib/toast";
import { useUIPreferences } from "../../lib/uiPreferences";

const fetchShelf = () => unwrap(api.GET("/api/v1/reading/shelf", { params: { query: { limit: 20 } } }));

/**
 * useReadingShelf lists the series in progress, with the chapter to read next.
 * The last shelf this browser saw shows at once while the current one loads,
 * so the section is in place on first paint instead of pushing the page down.
 */
export function useReadingShelf() {
  const { data: auth } = useAuthStatus();
  const name = auth ? `shelf:${accountKey(auth.account)}` : "";
  return useQuery({
    queryKey: ["progress", "shelf"],
    queryFn: async () => {
      const shelf = await fetchShelf();
      if (name) saveCopy(name, "", shelf);
      return shelf;
    },
    initialData: () => (name ? readCopy<Awaited<ReturnType<typeof fetchShelf>>>(name, "") : undefined),
    initialDataUpdatedAt: 0, // always stale: the real shelf is fetched right away
    staleTime: 30_000,
  });
}

const hiddenHint = "mangarr:reading-hidden";

/**
 * useHideReading is whether this kind of device leaves the shelf out of the
 * library, kept with the account. Until the account's settings arrive, what
 * this browser showed last holds, so the shelf doesn't flash by.
 */
function useHideReading() {
  const device = useDevice();
  const { preferences, save, ready } = useUIPreferences();
  const toast = useToast();
  const [hint] = useState(() => localStorage.getItem(hiddenHint) === "1");
  const on = preferences.options?.hideReadingOn ?? [];
  const hidden = ready ? on.includes(device) : hint;
  useEffect(() => {
    if (!ready) return;
    if (hidden) localStorage.setItem(hiddenHint, "1");
    else localStorage.removeItem(hiddenHint);
  }, [ready, hidden]);
  const hide = (yes: boolean) => void save({ options: { hideReadingOn: [...on.filter((d) => d !== device), ...(yes ? [device] : [])] } }).catch((e) => toast.fromError(e));
  return [hidden, hide] as const;
}

/** ContinueReading is the shelf of series in progress, with the chapter to read next. */
export function ContinueReading() {
  const { data } = useReadingShelf();
  // with no saved copy (first visit here) the shelf arrives late: open it gently instead of jumping
  const [late] = useState(() => !data);
  const [hidden, hide] = useHideReading();
  if (!data || data.items.length === 0) return null;
  if (hidden) return (
    <button type="button" onClick={() => hide(false)} className="mb-3 inline-flex min-h-8 items-center gap-1.5 rounded-md text-xs text-muted hover:text-fg pointer-coarse:min-h-11">
      <BookOpen className="size-3.5" />{t("Show what you're reading")}
    </button>
  );
  return (
    <section className={late ? "open-in mb-6" : "mb-6"}>
      <div>
        <div className="mb-2 flex items-center gap-1.5">
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <BookOpen className="size-4 text-info" />{" " + t("Continue reading")}<span className="font-normal text-muted">· {data.user}</span>
          </h2>
          <button type="button" title={t("Hide")} aria-label={t("Hide what you're reading")} onClick={() => hide(true)} className="-my-1 inline-flex size-7 items-center justify-center rounded-md text-muted/70 hover:bg-panel-2 hover:text-fg pointer-coarse:size-11 pointer-coarse:-my-3">
            <EyeOff className="size-3.5" />
          </button>
        </div>
        <div className={`${edgeRow} gap-3 pb-2`}>
          {data.items.map((it) => (
            <div key={it.seriesId} className="flex w-28 shrink-0 flex-col gap-1.5 sm:w-32" title={it.lastReadAt ? t("last read {when}", { when: relative(it.lastReadAt) }) : undefined}>
              <Link to={`/read/${it.next.chapterId}`} className="group relative" aria-label={t("Read {title} ch. {number}", { title: it.title, number: it.next.number })}>
                <Cover src={apiUrl(it.coverUrl)} alt={it.title} className="aspect-[2/3] w-full ring-accent/60 transition group-hover:ring-2" />
                <div className="absolute inset-0 flex items-center justify-center opacity-0 transition group-hover:opacity-100">
                  <span className="rounded-full bg-black/70 p-2.5 text-white">
                    <BookOpen className="size-5" />
                  </span>
                </div>
                {!it.next.available && (
                  <div className="absolute bottom-1.5 left-1.5">
                    <Badge tone="cover" title={t("Streamed from the source; the download is queued when you open it")}>{t("not downloaded")}</Badge>
                  </div>
                )}
              </Link>
              <Progress value={it.total ? (100 * it.read) / it.total : 0} tone="ok" />
              <Link to={`/series/${it.seriesId}`} className="line-clamp-2 text-xs font-medium leading-tight hover:text-accent-2">
                {it.title}
              </Link>
              <div className="-mt-0.5 text-xs text-muted">{t("ch.") + " "}{it.next.number} {it.page > 0 ? `· ${t("page {page}", { page: it.page })}` : tr("next")}
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
