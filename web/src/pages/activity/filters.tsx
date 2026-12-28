import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { api, unwrap } from "../../api/client";
import type { components } from "../../api/schema";
import { Input, Select } from "../../components/ui";
import { t } from "../../lib/i18n/core";
import { requesterName } from "../../lib/requester";

type Filters = components["schemas"]["ActivityFilters"];

/** useQueueFilters: the people and catalogs the queue can be filtered by. */
export const useQueueFilters = (kind: "download" | "reprocess") =>
  useQuery({ queryKey: ["queue", "filters", kind], queryFn: () => unwrap(api.GET("/api/v1/queue/filters", { params: { query: { kind } } })), placeholderData: (prev) => prev });

export const useHistoryFilters = () =>
  useQuery({ queryKey: ["history", "filters"], queryFn: () => unwrap(api.GET("/api/v1/history/filters")) });

/** SearchBox finds rows by title or chapter shortly after you stop typing. */
export function SearchBox({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [text, setText] = useState(value);
  const sent = useRef(value);
  const latest = useRef(onChange);
  useEffect(() => {
    latest.current = onChange;
  });
  // cleared or changed from outside (Clear filters, going back)
  useEffect(() => {
    if (value === sent.current) return;
    sent.current = value;
    setText(value);
  }, [value]);
  useEffect(() => {
    if (text === sent.current) return;
    const timer = setTimeout(() => {
      sent.current = text;
      latest.current(text);
    }, 250);
    return () => clearTimeout(timer);
  }, [text]);
  return (
    <div className="relative w-full sm:w-72">
      <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden="true" />
      <Input type="search" className="pl-9" placeholder={t("Search title or chapter")} aria-label={t("Search title or chapter")} value={text} onChange={(e) => setText(e.target.value)} />
    </div>
  );
}

const pick = "min-w-0 flex-1 sm:w-auto sm:max-w-64 sm:flex-none";

/** RequesterSelect picks whose work to show. A value from a link that isn't among the choices stays selectable. */
export function RequesterSelect({ options, value, onChange }: { options?: Filters["requesters"]; value: string; onChange: (v: string) => void }) {
  const known = options?.some((o) => o.value === value);
  return (
    <Select className={pick} aria-label={t("Requested by")} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{t("Requested by: anyone")}</option>
      {options?.map((o) => <option key={o.value} value={o.value}>{requesterName(o.by)}</option>)}
      {value && !known && <option value={value}>{t("Someone else")}</option>}
    </Select>
  );
}

export function SourceSelect({ options, value, onChange }: { options?: Filters["sources"]; value: string; onChange: (v: string) => void }) {
  const known = options?.some((o) => o.value === value);
  return (
    <Select className={pick} aria-label={t("Source")} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{t("Source: any")}</option>
      {options?.map((o) => <option key={o.value} value={o.value}>{o.name || o.value}</option>)}
      {value && !known && <option value={value}>{value}</option>}
    </Select>
  );
}
