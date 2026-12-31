import { t } from "../../lib/i18n/core";
import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import clsx from "clsx";
import { api, unwrap, type S } from "../../api/client";
import { BookOpen } from "lucide-react";
import { DataList } from "../../components/list/DataList";
import { Badge, Card, ErrorBox, Loading } from "../../components/ui";
import { useDocumentTitle } from "../../lib/documentTitle";
import { useListView, useLocalList, type Column } from "../../lib/listView";
import { bytes, languageName } from "../../lib/format";

type Summary = S["StorageSummary"];

// a drive with less than this share free gets a warning
const lowFreeShare = 0.1;

const statusLabel = (s: string) =>
  ({ ongoing: t("Ongoing"), completed: t("Completed"), hiatus: t("Hiatus"), cancelled: t("Cancelled"), unknown: t("Unknown") })[s] ?? s;
const statusColor: Record<string, string> = { ongoing: "bg-ok", completed: "bg-info", hiatus: "bg-warn", cancelled: "bg-err" };

const pct = (part: number, whole: number) => (whole > 0 ? Math.min(100, (part / whole) * 100) : 0);
const count = (n: number) => n.toLocaleString();

export function StoragePage() {
  const { data, isLoading, error } = useQuery({ queryKey: ["system-storage"], queryFn: () => unwrap(api.GET("/api/v1/system/storage")) });
  useDocumentTitle(t("Storage"));
  return (
    <>
      {isLoading && <Loading />}
      {error && <ErrorBox error={error} />}
      {data && (
        <div className="flex flex-col gap-6">
          <LibraryCard data={data} />
          <Folders data={data} />
          <div className="grid gap-6 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
            <Largest data={data} />
            <StatusCard data={data} />
          </div>
        </div>
      )}
    </>
  );
}

function Stat({ label, value, hint, good }: { label: string; value: string; hint?: ReactNode; good?: boolean }) {
  return (
    <div className="min-w-0">
      <div className="text-sm text-muted">{label}</div>
      <div className="text-xl font-semibold tabular-nums">{value}</div>
      {hint && <div className={clsx("text-xs", good ? "text-ok" : "text-muted")}>{hint}</div>}
    </div>
  );
}

function LibraryCard({ data }: { data: Summary }) {
  const lib = data.library;
  const downloaded = lib.bytes + lib.saved;
  return (
    <Card title={t("Library")}>
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
        <Stat label={t("On disk")} value={bytes(lib.bytes)} hint={t("{series} series · {files} chapters", { series: count(lib.series), files: count(lib.files) })} />
        <Stat label={t("Average chapter")} value={lib.files > 0 ? bytes(lib.bytes / lib.files) : "—"}
          hint={lib.files > 0 ? t("{pages} pages on average", { pages: Math.round(lib.pages / lib.files) }) : undefined} />
        <Stat label={t("Saved by processing")} value={bytes(lib.saved)} good={lib.saved > 0}
          hint={lib.saved > 0 ? t("{percent}% smaller than downloaded", { percent: Math.round(pct(lib.saved, downloaded)) }) : undefined} />
        <Stat label={t("Recycle bin")} value={bytes(data.recycleBytes)}
          hint={<Link to="/system/recycle-bin" className="text-accent-2 hover:underline">{data.recycleDays > 0
            ? t("{count} files, emptied after {days} days", { count: count(data.recycleFiles), days: data.recycleDays })
            : t("{count} files, kept until emptied", { count: count(data.recycleFiles) })}</Link>} />
        <Stat label={t("Image cache")} value={bytes(data.imageBytes)}
          hint={data.imageMaxBytes > 0 ? t("of {size} limit", { size: bytes(data.imageMaxBytes) }) : t("no limit")} />
      </div>
    </Card>
  );
}

function Bar({ parts, className }: { parts: { share: number; className: string }[]; className?: string }) {
  return (
    <div className={clsx("flex overflow-hidden rounded-full bg-panel-2", className ?? "h-2")}>
      {parts.map((p, i) => <span key={i} className={clsx("block h-full", p.className)} style={{ width: `${p.share}%` }} />)}
    </div>
  );
}

function Swatch({ className }: { className: string }) {
  return <i aria-hidden className={clsx("inline-block size-2.5 rounded-sm align-[-1px]", className)} />;
}

type Root = Summary["roots"][number];
type Big = Summary["largest"][number];

function Folders({ data }: { data: Summary }) {
  const firstOnDrive = new Map<string, string>();
  for (const r of data.roots) if (r.drive && !firstOnDrive.has(r.drive)) firstOnDrive.set(r.drive, r.path);
  const sharedWith = (r: Root) => (firstOnDrive.get(r.drive) === r.path ? undefined : firstOnDrive.get(r.drive));
  const measured = (r: Root) => !r.objectStorage && !r.error && r.driveTotal > 0;
  const free = (r: Root) => t("{free} free of {total}", { free: bytes(r.driveFree), total: bytes(r.driveTotal) });
  const shared = (r: Root) => sharedWith(r) && t("same drive as {path}", { path: sharedWith(r)!.split("/").filter(Boolean).pop() ?? "" });
  const low = (r: Root) => measured(r) && r.driveFree < r.driveTotal * lowFreeShare;
  const kind = (r: Root) => (r.objectStorage ? "S3" : t("Local folder"));
  const columns: Column<Root>[] = [
    { id: "folder", label: t("Folder"), text: (r) => r.path, sort: (r) => r.path, cell: (r) => <><span className="block font-mono text-xs font-medium">{r.path}</span><span className="block text-xs font-normal text-muted">{[r.name, kind(r)].filter(Boolean).join(", ")}</span></> },
    { id: "titles", label: t("Titles"), text: (r) => count(r.series), sort: (r) => r.series, desc: true, right: true },
    { id: "chapters", label: t("Chapters"), text: (r) => count(r.files), sort: (r) => r.files, desc: true, right: true },
    { id: "size", label: t("Size"), text: (r) => bytes(r.bytes), sort: (r) => r.bytes, desc: true, right: true, className: "whitespace-nowrap" },
    {
      id: "drive", label: t("Drive"), tone: (r) => (r.error ? "text-err" : low(r) ? "text-warn" : undefined),
      // a phone shows this line instead of the bar
      text: (r) => r.error || (measured(r) ? [free(r), shared(r), low(r) && t("low space")].filter(Boolean).join(", ") : t("Not measured on object storage")), sort: (r) => (measured(r) ? r.driveFree / r.driveTotal : undefined),
      cell: (r) => (r.error ? <Badge tone="err">{r.error}</Badge> : !measured(r) ? <span className="text-xs text-muted">{t("Not measured on object storage")}</span> : (
        <span className="flex min-w-44 flex-col gap-1">
          <Bar parts={[{ share: pct(r.bytes, r.driveTotal), className: "bg-accent" }, { share: pct(Math.max(0, r.driveTotal - r.driveFree - r.bytes), r.driveTotal), className: "bg-muted/50" }]} />
          <span className="text-xs text-muted">
            {free(r)}
            {shared(r) && <span title={sharedWith(r)}>{", " + shared(r)}</span>}
            {low(r) && <> <Badge tone="warn">{t("low space")}</Badge></>}
          </span>
        </span>
      )),
    },
    { id: "free", label: t("Free space"), text: (r) => (measured(r) ? bytes(r.driveFree) : ""), sort: (r) => (measured(r) ? r.driveFree : undefined), right: true, className: "whitespace-nowrap" },
    { id: "total", label: t("Drive size"), text: (r) => (measured(r) ? bytes(r.driveTotal) : ""), sort: (r) => (measured(r) ? r.driveTotal : undefined), desc: true, right: true, className: "whitespace-nowrap" },
    { id: "drivename", label: t("Drive name"), text: (r) => r.drive, sort: (r) => r.drive },
    { id: "kind", label: t("Kind"), text: kind, sort: kind },
    { id: "average", label: t("Average chapter"), text: (r) => (r.files ? bytes(r.bytes / r.files) : ""), sort: (r) => (r.files ? r.bytes / r.files : undefined), desc: true, right: true, className: "whitespace-nowrap" },
  ];
  const view = useListView<Root>({ id: "storage-folders", param: "", columns, shown: ["titles", "chapters", "size", "drive"], phoneShown: ["size", "drive"] });
  const source = useLocalList(view, { rows: data.roots, rowKey: (r) => String(r.id) });
  return (
    <div>
      <DataList
        view={view}
        source={source}
        search={false}
        fill={false}
        rowKey={(r) => String(r.id)}
        label={t("Folders")}
        section={{ title: t("Folders") }}
        count={(n) => t("{count} folders", { count: n })}
        empty={<p className="text-sm text-muted">{t("No libraries yet. Add one in Settings › Media.")}</p>}
      />
      {data.roots.some(measured) && (
        <div className="mt-2 flex flex-wrap gap-4 text-xs text-muted">
          <span><Swatch className="bg-accent" /> {t("Library")}</span>
          <span><Swatch className="bg-muted/50" /> {t("Other files on the drive")}</span>
          <span><Swatch className="border border-border bg-panel-2" /> {t("Free")}</span>
        </div>
      )}
    </div>
  );
}

function Largest({ data }: { data: Summary }) {
  const top = data.largest;
  const sum = top.reduce((n, s) => n + s.bytes, 0);
  const columns: Column<Big>[] = [
    { id: "title", label: t("Title"), text: (s) => s.title, sort: (s) => s.title, cell: (s) => <Link to={`/series/${s.id}`} className="hover:text-accent-2">{s.title}</Link> },
    { id: "chapters", label: t("Chapters"), text: (s) => count(s.files), sort: (s) => s.files, desc: true, right: true },
    { id: "size", label: t("Size"), text: (s) => bytes(s.bytes), sort: (s) => s.bytes, desc: true, right: true, className: "whitespace-nowrap" },
    { id: "average", label: t("Average chapter"), text: (s) => (s.files ? bytes(s.bytes / s.files) : ""), sort: (s) => (s.files ? s.bytes / s.files : undefined), desc: true, right: true, className: "whitespace-nowrap" },
    { id: "language", label: t("Language"), text: (s) => (s.language ? languageName(s.language) : ""), sort: (s) => s.language },
  ];
  const view = useListView<Big>({ id: "storage-largest", param: "", columns, shown: ["chapters", "size", "average"], usual: "-size" });
  const source = useLocalList(view, { rows: top, rowKey: (s) => String(s.id) });
  return (
    <div>
      <DataList
        view={view}
        source={source}
        search={false}
        fill={false}
        rowKey={(s) => String(s.id)}
        label={t("Largest titles")}
        section={{ title: t("Largest titles"), note: top.length > 0 && t("top {count} of {total}", { count: top.length, total: count(data.library.series) }) }}
        count={(n) => t("{count} titles", { count: n })}
        coverOf={(s) => s.id}
        actions={(s) => [{ label: t("Open title"), icon: <BookOpen />, to: `/series/${s.id}`, tap: true }]}
        empty={<p className="text-sm text-muted">{t("Nothing downloaded yet.")}</p>}
      />
      {top.length > 0 && (
        <p className="mt-2 text-sm text-muted">
          {t("The top {count} take {size}, {percent}% of the library.", { count: top.length, size: bytes(sum), percent: Math.round(pct(sum, data.library.bytes)) })}{" "}
          <Link to="/?sort=size" className="text-accent-2 hover:underline">{t("See all, sorted by size")}</Link>
        </p>
      )}
    </div>
  );
}

function StatusCard({ data }: { data: Summary }) {
  const total = data.library.bytes;
  return (
    <Card title={t("By status")}>
      <div className="flex flex-col gap-3">
        <Bar className="h-3" parts={data.byStatus.map((s) => ({ share: pct(s.bytes, total), className: statusColor[s.status] ?? "bg-muted/50" }))} />
        <dl className="flex flex-col gap-2 text-sm">
          {data.byStatus.map((s) => (
            <div key={s.status} className="flex justify-between gap-3">
              <dt className="text-muted"><Swatch className={statusColor[s.status] ?? "bg-muted/50"} /> {statusLabel(s.status)}</dt>
              <dd className="tabular-nums">{t("{size} · {count} series", { size: bytes(s.bytes), count: count(s.series) })}</dd>
            </div>
          ))}
        </dl>
        <h3 className="mt-2 text-sm font-semibold">{t("Already read")}</h3>
        <div className="flex justify-between gap-3 text-sm">
          <span className="text-muted">{t("Chapters read")}</span>
          <span className="tabular-nums">{t("{count} · {size}", { count: count(data.readFiles), size: bytes(data.readBytes) })}</span>
        </div>
        <p className="text-sm text-muted">
          <Link to="/cleanup" className="text-accent-2 hover:underline">{t("Cleanup rules")}</Link>{" " + t("can remove read chapters for you.")}
        </p>
      </div>
    </Card>
  );
}
