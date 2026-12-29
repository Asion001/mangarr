import { t } from "../../lib/i18n/core";
import { chapterState } from "../../lib/names";
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { api, unwrap } from "../../api/client";
import { usePushCommand } from "../../api/queries";
import { Badge, Button, EmptyState, ErrorBox, IconButton, Loading, PageHeader, Table, Td, Th } from "../../components/ui";
import { date } from "../../lib/format";
import { useListParam } from "../../lib/urlState";

export function WantedPage() {
  const [pageParam, setPage] = useListParam("page", "1");
  const page = Math.max(1, Number(pageParam) || 1);
  const push = usePushCommand();
  const { data, isLoading, error } = useQuery({
    queryKey: ["wanted", page],
    queryFn: () => unwrap(api.GET("/api/v1/wanted/missing", { params: { query: { page, pageSize: 50 } } })),
  });
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  return (
    <>
      <PageHeader
        title={t("Wanted")}
        subtitle={data ? t("Monitored chapters missing: {count}", { count: data.total }) : undefined}
        actions={
          <Button icon={<Search className="size-4" />} onClick={() => push.mutate({ name: "SearchMissing", label: t("Searching all missing chapters") })}>{t("Search all")}</Button>
        }
      />
      {isLoading && <Loading />}
      {error && <ErrorBox error={error} />}
      {data?.items.length === 0 && <EmptyState title={t("Nothing is missing")}>{t("Every monitored chapter is downloaded.")}</EmptyState>}
      {data && data.items.length > 0 && (
        <>
          <Table>
            <thead>
              <tr>
                <Th>{t("Series")}</Th>
                <Th>{t("Chapter")}</Th>
                <Th>{t("Title")}</Th>
                <Th>{t("Released")}</Th>
                <Th>{t("Releases")}</Th>
                <Th>{t("State")}</Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {data.items.map((c) => (
                <tr key={c.id}>
                  <Td>
                    <Link to={`/series/${c.seriesId}`} className="hover:text-accent-2">
                      {c.seriesTitle}
                    </Link>
                  </Td>
                  <Td className="font-mono text-xs">{c.number}</Td>
                  <Td className="max-w-xs truncate">{c.title}</Td>
                  <Td className="text-muted">{date(c.releaseDate)}</Td>
                  <Td>{c.releases}</Td>
                  <Td>
                    <Badge tone={c.state === "failed" ? "err" : c.state === "missing" ? "warn" : "info"}>{chapterState(c.state)}</Badge>
                  </Td>
                  <Td className="text-right">
                    <IconButton
                      title={t("Search")}
                      onClick={() => push.mutate({ name: "SearchMissing", body: { seriesId: c.seriesId, chapterIds: [c.id], explicit: true }, label: t("Searching ch. {number}", { number: c.number }) })}
                    >
                      <Search className="size-4" />
                    </IconButton>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
          <div className="mt-3 flex items-center justify-end gap-2 text-sm">
            <Button size="sm" disabled={page <= 1} onClick={() => setPage(String(page - 1))}>{t("Previous")}</Button>
            <span className="text-muted">
              {page} / {pages}
            </span>
            <Button size="sm" disabled={page >= pages} onClick={() => setPage(String(page + 1))}>{t("Next")}</Button>
          </div>
        </>
      )}
    </>
  );
}
