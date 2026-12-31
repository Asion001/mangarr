import { t } from "../../lib/i18n/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { api, unwrap, type S } from "../../api/client";
import { ChevronDown, ChevronRight } from "lucide-react";
import { DataList } from "../../components/list/DataList";
import { Badge, Button, ButtonLink, EmptyState } from "../../components/ui";
import { distinct, type FilterField } from "../../lib/listQuery";
import { useListView, useLocalList, type Column, type Grouping } from "../../lib/listView";
import { useQueryParam } from "../../lib/urlState";
import { dateTime, languageName, relative } from "../../lib/format";

type Row = S["Reliability"];
type State = "cooling" | "failing" | "healthy" | "idle";

/** stateOrder puts what needs a look first. */
const stateOrder: State[] = ["cooling", "failing", "healthy", "idle"];
const key = (r: Row) => `${r.moduleId}:${r.sourceId}`;

/** state is what the table says about a catalog: cooling down, failing (under 80% of 5+ requests worked), healthy, or not used. */
export function sourceState(r: Row): State {
  if (r.cooldownUntil && new Date(r.cooldownUntil) > new Date()) return "cooling";
  if (r.requests >= 5 && r.requests - r.failures < 0.8 * r.requests) return "failing";
  return r.requests > 0 ? "healthy" : "idle";
}

const stateLabel = (s: State) => ({ cooling: t("Cooling down"), failing: t("Failing"), healthy: t("Healthy"), idle: t("Not used") })[s];
const stateTone = (s: State) => ({ cooling: "err", failing: "warn", healthy: "ok", idle: "default" } as const)[s];
const rateTone = (pct: number) => (pct >= 95 ? "bg-ok" : pct >= 80 ? "bg-warn" : "bg-err");
const seconds = (ms: number) => (ms ? (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`) : "—");
const pctOf = (r: Row) => (r.requests ? Math.round(((r.requests - r.failures) / r.requests) * 100) : null);

/** Reliability shows how each catalog answered over the last day or week, with each opening in detail under its row. */
export function Reliability() {
  const [days, setDays] = useQueryParam("days", "1");
  const [picked, setPicked] = useQueryParam("source", "");
  const { data, isLoading, error } = useQuery({
    queryKey: ["catalogs-reliability", days],
    queryFn: () => unwrap(api.GET("/api/v1/catalogs/reliability", { params: { query: { days: days === "7" ? 7 : 1 } } })),
    refetchInterval: 60_000,
  });
  const week = days === "7";
  const columns: Column<Row>[] = [
    {
      id: "source", label: t("Source"), text: (r) => r.name, sort: (r) => r.name,
      cell: (r) => <><span className="block">{r.name}</span><span className="block text-xs font-normal text-muted">{[r.lang && languageName(r.lang), !r.enabled && t("off")].filter(Boolean).join(", ")}</span></>,
    },
    {
      id: "success", label: t("Success"), text: (r) => (pctOf(r) === null ? "" : `${pctOf(r)}%`), sort: (r) => pctOf(r) ?? undefined, className: "min-w-40",
      cell: (r) => {
        const pct = pctOf(r);
        return (
          <span className="flex items-center gap-2">
            <span className="w-10 tabular-nums">{pct === null ? "—" : `${pct}%`}</span>
            <span className="block h-1.5 flex-1 overflow-hidden rounded-full bg-border">
              <span className={clsx("block h-full", pct !== null && rateTone(pct))} style={{ width: `${pct ?? 0}%` }} />
            </span>
          </span>
        );
      },
    },
    { id: "requests", label: t("Requests"), alone: true, text: (r) => t("{count} requests", { count: r.requests.toLocaleString() }), cell: (r) => r.requests.toLocaleString(), sort: (r) => r.requests, desc: true, right: true },
    { id: "median", label: t("Median time"), text: (r) => seconds(r.medianMs), sort: (r) => r.medianMs || undefined, desc: true, right: true, className: "whitespace-nowrap" },
    { id: "fallback", label: t("Fallback used"), text: (r) => (r.fallbacks ? r.fallbacks.toLocaleString() : ""), sort: (r) => r.fallbacks, desc: true, right: true },
    { id: "state", label: t("State"), text: (r) => stateLabel(sourceState(r)), sort: (r) => stateOrder.indexOf(sourceState(r)), tone: (r) => ({ cooling: "text-err", failing: "text-warn", healthy: "text-ok", idle: undefined })[sourceState(r)], cell: (r) => <Badge tone={stateTone(sourceState(r))}>{stateLabel(sourceState(r))}</Badge> },
    { id: "slowest", label: t("Slowest tenth"), text: (r) => (r.p90Ms ? seconds(r.p90Ms) : ""), sort: (r) => r.p90Ms || undefined, desc: true, right: true, className: "whitespace-nowrap" },
    { id: "failures", label: t("Failures"), text: (r) => (r.failures ? r.failures.toLocaleString() : ""), sort: (r) => r.failures, desc: true, right: true },
    { id: "throttled", label: t("Slowed down"), text: (r) => (r.throttled ? r.throttled.toLocaleString() : ""), sort: (r) => r.throttled, desc: true, right: true },
    { id: "titles", label: t("Titles"), text: (r) => r.series.toLocaleString(), sort: (r) => r.series, desc: true, right: true },
    { id: "titlesfailing", label: t("Titles failing"), text: (r) => (r.failingSeries ? r.failingSeries.toLocaleString() : ""), sort: (r) => r.failingSeries, desc: true, right: true },
    { id: "language", label: t("Language"), text: (r) => (r.lang ? languageName(r.lang) : ""), sort: (r) => r.lang },
    { id: "module", label: t("Module"), text: (r) => r.moduleName, sort: (r) => r.moduleName },
    { id: "paused", label: t("Paused until"), text: (r) => (sourceState(r) === "cooling" ? dateTime(r.cooldownUntil!) : ""), sort: (r) => (sourceState(r) === "cooling" ? r.cooldownUntil : undefined), className: "whitespace-nowrap" },
    { id: "error", label: t("Last error"), text: (r) => r.recentFailures[0]?.error ?? "", className: "max-w-md text-xs text-err" },
  ];
  const languages = [...new Set((data ?? []).map((r) => r.lang).filter(Boolean))];
  const filters: FilterField<Row>[] = [
    { key: "state", label: t("State"), kind: "choice", options: stateOrder.map((s) => ({ value: s, label: stateLabel(s) })), get: sourceState },
    { key: "language", label: t("Language"), kind: "choice", options: languages.map((l) => ({ value: l, label: languageName(l) })), get: (r) => r.lang },
    { key: "module", label: t("Module"), kind: "choice", options: distinct((data ?? []).map((r) => r.moduleName)), get: (r) => r.moduleName },
    { key: "failing", label: t("Titles failing"), kind: "number", hint: ">0", get: (r) => r.failingSeries },
    { key: "success", label: t("Success"), kind: "number", hint: "<80", get: pctOf },
    { key: "requests", label: t("Requests"), kind: "number", hint: ">100", get: (r) => r.requests },
  ];
  const groupings: Grouping<Row>[] = [
    { id: "state", label: t("State"), key: sourceState, order: (r) => String(stateOrder.indexOf(sourceState(r))), head: (r) => stateLabel(sourceState(r)) },
    { id: "language", label: t("Language"), key: (r) => r.lang, head: (r) => (r.lang ? languageName(r.lang) : t("Every language")) },
    { id: "module", label: t("Module"), key: (r) => r.moduleName, head: (r) => r.moduleName },
  ];
  const view = useListView<Row>({ id: "reliability", columns, shown: ["success", "requests", "median", "fallback", "state"], phoneShown: ["success", "requests", "state"], groupings });
  const source = useLocalList(view, { rows: data ?? undefined, rowKey: key, filters, loading: isLoading, error });
  return (
    <DataList
      view={view}
      source={source}
      rowKey={key}
      label={t("Reliability")}
      count={(n) => t("{count} sources", { count: n })}
      filters={filters}
      fill={false}
      actions={(r) => [{ label: picked === key(r) ? t("Close {name}", { name: r.name }) : t("Open {name}", { name: r.name }), icon: picked === key(r) ? <ChevronDown /> : <ChevronRight />, run: () => setPicked(picked === key(r) ? "" : key(r)), tap: true }]}
      tint={(r) => picked === key(r)}
      detail={(r) => (picked === key(r) ? <Detail row={r} days={week ? 7 : 1} /> : undefined)}
      rowSheet={(r) => <Detail row={r} days={week ? 7 : 1} />}
      pageActions={[{
        label: week ? t("Last 7 days") : t("Last 24 hours"),
        main: true,
        items: [{ label: t("Last 24 hours"), run: () => setDays("1") }, { label: t("Last 7 days"), run: () => setDays("7") }],
      }]}
      empty={<EmptyState title={t("No requests yet")}>{t("Sources show here once series use them.")}</EmptyState>}
    />
  );
}

function Detail({ row: r, days }: { row: Row; days: number }) {
  const qc = useQueryClient();
  const st = sourceState(r);
  const pct = pctOf(r);
  const resume = async () => {
    await unwrap(api.PUT("/api/v1/catalogs", { body: { [key(r)]: { clearCooldown: true } } }));
    await Promise.all([qc.invalidateQueries({ queryKey: ["catalogs-reliability"] }), qc.invalidateQueries({ queryKey: ["catalogs"] })]);
  };
  const peak = Math.max(1, ...r.points.map((p) => p.requests));
  return (
    <div className="py-1">
      <div className="mb-3 flex flex-wrap gap-2">
        {st === "cooling" && <Button size="sm" onClick={resume}>{t("End cooldown now")}</Button>}
        <ButtonLink to={`/activity/downloads?status=failed&source=${encodeURIComponent(key(r))}`} size="sm">{t("Show its failed downloads")}</ButtonLink>
      </div>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-4 text-sm">
        <Stat label={st === "cooling" ? t("Cooling down") : t("State")} value={st === "cooling" && r.cooldownUntil ? t("until {time}", { time: new Date(r.cooldownUntil).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }) }) : stateLabel(st)} hint={r.cooldownReason} />
        <Stat label={days === 7 ? t("Success, 7 days") : t("Success, 24 hours")} value={pct === null ? "—" : `${pct}%`} hint={t("{failed} of {n} requests failed", { failed: r.failures, n: r.requests })} />
        <Stat label={t("Median time")} value={seconds(r.medianMs)} hint={r.p90Ms ? t("slowest 10%: {time}", { time: seconds(r.p90Ms) }) : undefined} />
        <Stat label={t("Fallback used")} value={String(r.fallbacks)} hint={t("downloads that moved to another source")} />
        <Stat label={t("Series")} value={String(r.series)} hint={r.failingSeries ? t("{n} failing their checks", { n: r.failingSeries }) : undefined} />
      </div>
      <div className="mt-4">
        <div role="img" aria-label={days === 7 ? t("Requests and failures over 7 days") : t("Requests and failures over 24 hours")} className="flex h-14 items-end gap-0.5">
          {r.points.map((p) => {
            const ok = p.requests ? (p.requests - p.failures) / p.requests : 1;
            return (
              <span
                key={p.at}
                title={`${new Date(p.at).toLocaleString()}: ${p.requests - p.failures}/${p.requests}`}
                className={clsx("block flex-1 rounded-t-sm", !p.requests ? "bg-border" : ok >= 0.95 ? "bg-ok" : ok >= 0.8 ? "bg-warn" : "bg-err")}
                style={{ height: p.requests ? `${Math.max(8, (p.requests / peak) * 100)}%` : "3px" }}
              />
            );
          })}
        </div>
        <div className="mt-1 flex justify-between text-[11px] text-muted"><span>{days === 7 ? t("7 days ago") : t("24 hours ago")}</span><span>{t("now")}</span></div>
      </div>
      <h3 className="mb-1 mt-4 text-xs font-semibold uppercase tracking-wide text-muted">{t("Recent failures")}</h3>
      {r.recentFailures.length === 0 ? (
        <p className="text-sm text-muted">{t("None since the server started.")}</p>
      ) : (
        <ul className="divide-y divide-border/60 text-sm">
          {r.recentFailures.slice(0, 8).map((f, i) => (
            <li key={i} className="flex flex-wrap gap-x-3 py-1.5">
              <span className="w-24 shrink-0 text-muted">{relative(f.at)}</span>
              <span className="min-w-0 flex-1">{f.what || t("Request")}</span>
              <span className="break-all font-mono text-xs text-err">{f.error}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div>
      <div className="text-muted">{label}</div>
      <div className="text-lg font-semibold tabular-nums">{value}</div>
      {hint && <div className="text-xs text-muted">{hint}</div>}
    </div>
  );
}
