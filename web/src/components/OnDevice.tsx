import { t } from "../lib/i18n/core";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { Check, Smartphone, WifiOff } from "lucide-react";
import clsx from "clsx";
import type { RowAction } from "./list/actions";
import { bytes } from "../lib/format";
import { useToast } from "../lib/toast";
import { estimateBytes, offlineReady, queueSave, removeChapter, saveChapterById, savedChapters, saving, savingNow, useSavedChapters, useSaveQueue, type QueuedChapter, type SavedChapter } from "../lib/offline/store";
import { useReachable } from "../lib/offline/connection";

/** useOfflineReady is true once a service worker answers this page, so chapters can be saved on the device. */
export function useOfflineReady() {
  const [ready, setReady] = useState(offlineReady);
  useEffect(() => {
    const on = () => setReady(offlineReady());
    navigator.serviceWorker?.addEventListener("controllerchange", on);
    return () => navigator.serviceWorker?.removeEventListener("controllerchange", on);
  }, []);
  return ready;
}

/** DeviceIcon is a phone: a tick once a chapter is all on this device, a ring filling while it saves. */
export function DeviceIcon({ chapter, className = "size-4" }: { chapter?: SavedChapter; className?: string }) {
  const done = !!chapter && !saving(chapter);
  const part = chapter && saving(chapter) ? Math.round((100 * chapter.saved) / Math.max(1, chapter.pages)) : 0;
  return (
    <span className={clsx("relative inline-grid place-items-center", className, done ? "text-ok" : chapter ? "text-accent-2" : "text-muted")}>
      <Smartphone className="size-full" />
      {done && <Check className="absolute size-[55%]" strokeWidth={3} />}
      {chapter && !done && (
        <span className="absolute bottom-[18%] left-[34%] right-[34%] h-[8%] overflow-hidden rounded-full bg-border">
          <span className="block h-full bg-accent" style={{ width: `${part}%` }} />
        </span>
      )}
    </span>
  );
}

/** useSaveChapter saves a chapter on this device; one whose save stopped (the connection dropped) carries on. */
export function useSaveChapter() {
  const toast = useToast();
  return (id: number) => {
    if (!savingNow(id)) saveChapterById(id).catch(() => toast.error(t("Couldn't save the chapter on this device")));
  };
}

/**
 * useSaveNext is the menu that queues the next unread chapters to be saved on
 * this device. The next ones are those not saved or waiting yet, so asking
 * for the next 5 twice queues 10.
 */
export function useSaveNext(unread: QueuedChapter[], all: QueuedChapter[]): RowAction | undefined {
  const ready = useOfflineReady();
  const saved = useSavedChapters();
  const waiting = useSaveQueue();
  const toast = useToast();
  if (!ready || !all.length) return undefined;
  const save = (chapters: QueuedChapter[]) => {
    const added = queueSave(chapters);
    if (added === 0) return toast.info(t("Already on this device"));
    toast.info(t("Saving {count} chapters on this device", { count: added }));
  };
  const queued = new Set(waiting.map((q) => q.id));
  const rest = unread.filter((c) => !saved[c.id] && !queued.has(c.id));
  const here = all.filter((c) => saved[c.id]).map((c) => c.id);
  const icon = <Smartphone />;
  const size = (n: number) => `~${bytes(estimateBytes(savedChapters(), n))}`;
  const items: RowAction[] = [5, 10, 15]
    .filter((n) => rest.length > 0 && (n === 5 || rest.length > n - 5))
    .map((n) => ({ label: `${t("Next {count} unread", { count: n })} · ${size(Math.min(n, rest.length))}`, icon, run: () => save(rest.slice(0, n)) }));
  if (rest.length > 15) items.push({ label: `${t("All unread ({count})", { count: rest.length })} · ${size(rest.length)}`, icon, run: () => save(rest) });
  if (here.length) items.push({ label: t("Remove from this device"), icon, danger: true, run: () => Promise.all(here.map(removeChapter)) });
  return items.length ? { label: t("Save on device"), icon, main: true, items } : undefined;
}

/** OfflineBanner shows at the top of the app while the server doesn't answer. */
export function OfflineBanner() {
  const reachable = useReachable();
  const ready = useOfflineReady();
  // without a service worker nothing shows offline, so there's nothing to point at
  if (reachable || !ready) return null;
  return (
    <div role="status" className="mb-4 flex items-center gap-2 rounded-lg border border-warn/45 bg-warn/15 px-3 py-2 text-sm">
      <WifiOff className="size-4 shrink-0 text-warn" />
      <span className="min-w-0 flex-1">{t("You're offline. Saved chapters still open.")}</span>
      <Link to="/on-device" className="shrink-0 font-medium text-accent-2 hover:underline">{t("On this device")}</Link>
    </div>
  );
}
