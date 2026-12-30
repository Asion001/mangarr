import { t } from "../../lib/i18n/core";
import { Link } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BookOpen, Trash2 } from "lucide-react";
import { api, unwrap, type S } from "../../api/client";
import { DataList } from "../../components/list/DataList";
import { EmptyState } from "../../components/ui";
import { useDocumentTitle } from "../../lib/documentTitle";
import { dateTime } from "../../lib/format";
import type { FilterField } from "../../lib/listQuery";
import { useListView, useLocalList, type Column, type Grouping } from "../../lib/listView";
import { useToast } from "../../lib/toast";

type Blocked = S["BlocklistView"];

const daysAgo = (at: string) => (Date.now() - Date.parse(at)) / 86_400_000;
const distinct = (values: string[]) => [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b)).map((value) => ({ value, label: value }));

export function BlocklistPage() {
  const qc = useQueryClient();
  const toast = useToast();
  useDocumentTitle(t("Blocklist"));
  const { data, isLoading, error } = useQuery({ queryKey: ["blocklist"], queryFn: () => unwrap(api.GET("/api/v1/blocklist")) });
  const remove = async (ids: number[]) => {
    try {
      for (const id of ids) await unwrap(api.DELETE("/api/v1/blocklist/{id}", { params: { path: { id } } }));
    } catch (e) {
      toast.fromError(e);
    } finally {
      await qc.invalidateQueries({ queryKey: ["blocklist"] });
    }
  };
  const columns: Column<Blocked>[] = [
    { id: "title", label: t("Title"), text: (b) => b.seriesTitle, cell: (b) => <Link to={`/series/${b.seriesId}`} className="hover:text-accent-2">{b.seriesTitle}</Link>, sort: (b) => b.seriesTitle },
    { id: "source", label: t("Source"), text: (b) => b.sourceName, sort: (b) => b.sourceName },
    { id: "scanlator", label: t("Scanlator"), text: (b) => b.scanlator, sort: (b) => b.scanlator, className: "text-muted" },
    { id: "reason", label: t("Reason"), text: (b) => b.reason, sort: (b) => b.reason, className: "max-w-md text-xs text-err", tone: () => "text-err" },
    { id: "date", label: t("Date"), text: (b) => dateTime(b.createdAt), sort: (b) => Date.parse(b.createdAt), desc: true, className: "whitespace-nowrap text-muted" },
  ];
  const groupings: Grouping<Blocked>[] = [
    { id: "title", label: t("Title"), key: (b) => String(b.seriesId), order: (b) => b.seriesTitle, head: (b) => b.seriesTitle, coverOf: (b) => b.seriesId },
    { id: "source", label: t("Source"), key: (b) => b.sourceName, head: (b) => b.sourceName || t("No source") },
    { id: "scanlator", label: t("Scanlator"), key: (b) => b.scanlator, head: (b) => b.scanlator || t("No scanlator") },
  ];
  const filters: FilterField<Blocked>[] = [
    { key: "source", label: t("Source"), kind: "choice", options: distinct((data ?? []).map((b) => b.sourceName)), get: (b) => b.sourceName },
    { key: "scanlator", label: t("Scanlator"), kind: "choice", options: distinct((data ?? []).map((b) => b.scanlator)), get: (b) => b.scanlator },
    { key: "title", label: t("Title"), kind: "text", get: (b) => b.seriesTitle },
    { key: "reason", label: t("Reason"), kind: "text", get: (b) => b.reason },
    { key: "days", label: t("Days ago"), kind: "days", get: (b) => daysAgo(b.createdAt) },
  ];
  const view = useListView({ id: "blocklist", columns, shown: ["source", "scanlator", "reason", "date"], phoneShown: ["source", "reason"], groupings, usual: "-date" });
  const source = useLocalList(view, { rows: data ?? undefined, rowKey: (b) => String(b.id), filters, loading: isLoading, error });
  const many = (ids: number[], done?: () => void) => ({ label: t("Remove from blocklist"), icon: <Trash2 />, danger: true, run: () => remove(ids).then(done) });
  return (
    <DataList
      view={view}
      source={source}
      rowKey={(b) => String(b.id)}
      label={t("Blocklist")}
      count={(n) => t("{count} releases", { count: n.toLocaleString() })}
      filters={filters}
      coverOf={(b) => b.seriesId}
      actions={(b) => [{ label: t("Open title"), icon: <BookOpen />, to: `/series/${b.seriesId}` }, many([b.id])]}
      bulk={(s) => [many(s.keys.map(Number), s.clear)]}
      empty={<EmptyState title={t("Blocklist is empty")}>{t("Releases that failed or were rejected; they are never downloaded again.")}</EmptyState>}
    />
  );
}
