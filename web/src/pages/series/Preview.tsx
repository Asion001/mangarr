import { t } from "../../lib/i18n/core";
import { useId, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Link, useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { BookOpen, Check, Plus, PlusCircle } from "lucide-react";
import { api, unwrap, type LookupResult, type S } from "../../api/client";
import { useChapters, useProfiles, useSeries } from "../../api/queries";
import { Button, ErrorBox, Field, Modal, Select, Spinner } from "../../components/ui";
import { useAccount, type Perm } from "../../lib/account";
import { useToast } from "../../lib/toast";
import { readable } from "./chapterCells";

type Series = S["SeriesResource"];

/** previewPermissions: any of them lets someone open titles that aren't in the library. */
export const previewPermissions: Perm[] = ["library.add", "requests.manage", "requests.create"];

/** useOpenPreview opens a title without adding it, then shows its page. */
export function useOpenPreview() {
  const nav = useNavigate();
  const toast = useToast();
  const [opening, setOpening] = useState("");
  const open = async (key: string, body: S["TitlePreviewInput"]) => {
    setOpening(key);
    try {
      const res = await unwrap(api.POST("/api/v1/previews", { body }));
      nav(`/series/${res.seriesId}`);
    } catch (e) {
      toast.fromError(e, t("Couldn't open the title"));
    } finally {
      setOpening("");
    }
  };
  return { open, opening };
}

/** ReadButton opens a metadata search result as a preview. */
export function ReadButton({ result, language }: { result: LookupResult; language?: string }) {
  const { open, opening } = useOpenPreview();
  const key = `${result.moduleId}:${result.id}`;
  return (
    <Button
      size="sm"
      icon={<BookOpen className="size-3.5" />}
      loading={opening === key}
      title={t("Read without adding it: pages stream from the source and nothing is downloaded")}
      onClick={() =>
        void open(key, {
          metadata: { moduleId: result.moduleId, provider: result.provider, id: result.id },
          title: result.title,
          titles: (result.altTitles ?? []).slice(0, 10),
          language: language || undefined,
        })
      }
    >
      {t("Read")}
    </Button>
  );
}

/** AddPreviewButton adds a preview to the library, or asks for it. */
export function AddPreviewButton({ seriesId, title, onAdded, className }: { seriesId: number; title: string; onAdded?: () => void; className?: string }) {
  const { can } = useAccount();
  const nav = useNavigate();
  const [adding, setAdding] = useState(false);
  const { data: series } = useSeries(adding ? seriesId : 0);
  if (can("library.add")) {
    return (
      <>
        <Button className={className} loading={adding && !series} icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>{t("Add to library…")}</Button>
        {/* over the page: the reader moves what is inside it */}
        {adding && series && createPortal(<AddPreviewModal series={series} onAdded={onAdded} onClose={() => setAdding(false)} />, document.body)}
      </>
    );
  }
  if (!can("requests.create")) return null;
  return <Button className={className} icon={<PlusCircle className="size-4" />} onClick={() => nav(`/requests?tab=ask&q=${encodeURIComponent(title)}`)}>{t("Request")}</Button>;
}

/** PreviewEnd closes a chapter of a preview in the reader: keep the title, or go back to it. */
export function PreviewEnd({ seriesId, title }: { seriesId: number; title: string }) {
  const { can } = useAccount();
  const [added, setAdded] = useState(false);
  const adds = can("library.add");
  if (added) return <p role="status" className="text-sm text-ok">{t("{title} added", { title })}</p>;
  return (
    <div
      className="flex flex-col gap-3 rounded-lg border border-border bg-panel p-4 text-center text-fg"
      onPointerDown={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <p className="text-sm">
        <b>{t("Enjoying it?")}</b>{" "}
        {adds ? t("Add it to your library to get new chapters. You carry on from here.") : t("Ask for it to be added. You carry on from here.")}
      </p>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <AddPreviewButton seriesId={seriesId} title={title} onAdded={() => setAdded(true)} />
        <Link to={`/series/${seriesId}`} className="inline-flex min-h-9 items-center rounded-md px-3 text-sm text-muted hover:text-fg">{t("Back to the preview")}</Link>
      </div>
    </div>
  );
}

const SAMPLES = 3;

/**
 * SampleChapters are a preview's first chapters to try, with the whole list
 * one press away.
 */
export function SampleChapters({ series, children }: { series: Series; children: ReactNode }) {
  const { data: chapters, error } = useChapters(series.id);
  const [all, setAll] = useState(false);
  const headingId = useId();
  const link = series.sources?.[0];
  const first = (chapters ?? []).filter(readable).sort((a, b) => a.numberSort - b.numberSort).slice(0, SAMPLES);
  // the chapter list is fetched after the preview opens
  const fetching = !chapters || (chapters.length === 0 && !link?.lastCheckedAt && !link?.lastError);
  return (
    <section aria-labelledby={headingId} className="mt-2">
      <h2 id={headingId} className="text-lg font-semibold">{t("Try the first chapters")}</h2>
      <p className="mb-3 mt-1 text-sm text-muted">
        {link?.sourceName
          ? t("Pages come straight from {source}. Nothing is downloaded, and your place is kept if you add it.", { source: link.sourceName })
          : t("Pages come straight from the source. Nothing is downloaded, and your place is kept if you add it.")}
      </p>
      {error ? <ErrorBox error={error} />
        : first.length > 0 ? (
          <ul className="divide-y divide-border rounded-lg border border-border bg-panel">
            {first.map((c) => (
              <li key={c.id}>
                <Link to={`/read/${c.id}`} className="group flex min-h-13 items-center gap-3 px-3.5 py-2">
                  <span className="min-w-0 flex-1 truncate text-sm font-medium group-hover:text-accent-2">
                    {t("Chapter")} {c.number}
                    {c.title && c.title !== c.number && <span className="ml-2 font-normal text-muted">{c.title}</span>}
                  </span>
                  {c.readBy.some((r) => r.completed) && <Check className="size-4 text-ok" aria-label={t("Finished")} />}
                  <span className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-panel-2 px-3 text-sm"><BookOpen className="size-3.5" />{t("Read")}</span>
                </Link>
              </li>
            ))}
          </ul>
        ) : fetching ? <div role="status" className="flex items-center gap-2 py-4 text-sm text-muted"><Spinner />{t("Getting the chapter list…")}</div>
        : <p className="text-sm text-muted">{t("The source has no chapters to read.")}</p>}
      {(chapters?.length ?? 0) > first.length && (
        <Button size="sm" className="mt-3" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? t("Hide all chapters") : t("Show all chapters")} · {chapters?.length}
        </Button>
      )}
      {all && <div className="mt-4">{children}</div>}
    </section>
  );
}

/** AddPreviewModal adds a preview to the library, keeping its chapters and progress. */
function AddPreviewModal({ series, onAdded, onClose }: { series: Series; onAdded?: () => void; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const { data: profiles } = useProfiles();
  const [monitor, setMonitor] = useState("all");
  const [profileId, setProfileId] = useState(0);
  const [saving, setSaving] = useState<"" | "download" | "later">("");
  const add = async (searchMissing: boolean) => {
    setSaving(searchMissing ? "download" : "later");
    try {
      await unwrap(
        api.POST("/api/v1/series", {
          body: {
            title: series.title,
            language: series.language || undefined,
            profileId: profileId || undefined,
            monitor: monitor as "all",
            searchMissing,
            sources: (series.sources ?? []).map((l) => ({ moduleId: l.moduleId, sourceId: l.sourceId, url: l.mangaUrl, title: l.title, sourceName: l.sourceName, lang: l.lang })),
          },
        }),
      );
      toast.success(t("{title} added", { title: series.title }));
      void qc.invalidateQueries({ queryKey: ["discover"] });
      await qc.invalidateQueries({ queryKey: ["series"] });
      onClose();
      onAdded?.();
    } catch (e) {
      toast.fromError(e, t("Couldn't add the title"));
    } finally {
      setSaving("");
    }
  };
  return (
    <Modal
      open
      onClose={onClose}
      title={t("Add {title} to the library", { title: series.title })}
      footer={
        <>
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button loading={saving === "later"} disabled={!!saving} onClick={() => void add(false)}>{t("Add without downloading")}</Button>
          <Button variant="primary" loading={saving === "download"} disabled={!!saving} onClick={() => void add(true)}>{t("Add and download")}</Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <p className="text-sm text-muted">{t("Its chapters and your reading progress stay as they are.")}</p>
        <Field label={t("Monitor")}>
          <Select value={monitor} onChange={(e) => setMonitor(e.target.value)}>
            <option value="all">{t("All chapters")}</option>
            <option value="future">{t("Future chapters only")}</option>
            <option value="none">{t("Nothing, just track it")}</option>
          </Select>
        </Field>
        <Field label={t("Profile")}>
          <Select value={profileId} onChange={(e) => setProfileId(Number(e.target.value))}>
            <option value={0}>{t("Default for the language")}</option>
            {profiles?.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </Select>
        </Field>
      </div>
    </Modal>
  );
}
