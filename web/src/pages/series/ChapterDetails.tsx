import { ExternalLink, Eye } from "lucide-react";
import { type Chapter } from "../../api/client";
import { Badge, Modal } from "../../components/ui";
import { useAccount } from "../../lib/account";
import { bytes, date, relative } from "../../lib/format";
import { t } from "../../lib/i18n/core";
import { eta } from "../../lib/liveProgress";

/** ChapterDetails is everything about one chapter the list leaves out: its file, its releases and who read it. */
export function ChapterDetails({ chapter: c, onClose }: { chapter: Chapter; onClose: () => void }) {
  const { account } = useAccount();
  const f = c.file;
  return (
    <Modal open onClose={onClose} title={t("Chapter {number}", { number: c.number })}>
      <div className="flex flex-col gap-5 text-sm">
        {f && (
          <section>
            <h3 className="mb-1.5 text-xs font-semibold text-muted">{t("File")}</h3>
            <p>{[t("{size}, {count} pages", { size: bytes(f.size), count: f.pageCount }), `${f.avgWidth}px`, f.format].filter(Boolean).join(", ")}</p>
            <p className="text-muted">{f.scanlator || f.sourceName}</p>
            {f.sizeOriginal > f.size && <p className="text-muted">{t("{percent}% smaller than the original ({size})", { percent: Math.round(100 - (100 * f.size) / f.sizeOriginal), size: bytes(f.sizeOriginal) })}</p>}
            {!!f.processSeconds && <p className="text-muted">{t("Processed in {time}", { time: eta(f.processSeconds) })}</p>}
            {f.upscaled && <p className="text-muted">{t("upscaled")}{f.upscaleModel && ` (${f.upscaleModel})`}</p>}
            {f.processState === "failed" && <p className="text-err">{f.processError}</p>}
          </section>
        )}
        <section>
          <h3 className="mb-1.5 text-xs font-semibold text-muted">{t("Releases")}</h3>
          {c.releases.length === 0 ? <p className="text-muted">{t("No releases.")}</p> : (
            <ul className="flex flex-col gap-2">
              {c.releases.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center gap-2">
                  <Badge>{r.sourceName}</Badge>
                  <span className={r.removed ? "text-muted line-through" : ""}>{r.name}</span>
                  {r.scanlator && <span className="text-muted">{r.scanlator}</span>}
                  <span className="text-muted">{date(r.uploadDate)}</span>
                  {r.blocklisted && <Badge tone="err">{t("blocklisted")}</Badge>}
                  {f?.releaseId === r.id && <Badge tone="ok">{t("current file")}</Badge>}
                  {r.webUrl && <a href={r.webUrl} target="_blank" rel="noreferrer" aria-label={t("Open on the site")} className="inline-flex size-7 items-center justify-center rounded-md text-muted hover:text-accent-2"><ExternalLink className="size-3.5" /></a>}
                </li>
              ))}
            </ul>
          )}
        </section>
        <section>
          <h3 className="mb-1.5 text-xs font-semibold text-muted">{t("Read by")}</h3>
          <div className="flex flex-wrap gap-1.5">
            {c.readBy.map((r) => (
              <Badge key={r.userId} tone={r.completed ? "ok" : "info"} title={r.completed ? t("read {when}", { when: relative(r.readAt) }) : t("page {page}", { page: r.page })}>
                <Eye className="size-3" /> {account?.kind === "user" ? (r.completed ? t("Read") : t("page {page}", { page: r.page })) : r.name}
              </Badge>
            ))}
            {c.readBy.length === 0 && <span className="text-muted">{t("Nobody yet")}</span>}
          </div>
        </section>
        {c.job?.error && <p className="text-err">{t("Last error:")} {c.job.error}</p>}
      </div>
    </Modal>
  );
}
