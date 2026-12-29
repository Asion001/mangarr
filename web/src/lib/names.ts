// Words for the names the server uses internally. The API keeps its names;
// people read these. A name nobody listed here is still split into words.
import { label, t } from "./i18n/core";

/** words splits an internal name: "DiskScan" and "disk-scan" → "Disk scan". */
export function words(name: string): string {
  const spaced = name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[-_]+/g, " ").trim().toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** taskName names a server command: "DiskScan" → "Disk scan". check-i18n makes sure each has a translation. */
export const taskName = (name: string) => label(words(name));

/** commandStatus reads the status of a command run. */
export function commandStatus(status: string): string {
  switch (status) {
    case "queued": return t("queued");
    case "started": return t("running");
    case "completed": return t("completed");
    case "failed": return t("failed");
    case "orphaned": return t("interrupted");
  }
  return status;
}

/** triggerText reads what started a command: "Scheduled", "Manual · Roma", "Title added". */
export function triggerText(trigger: string): string {
  if (trigger.startsWith("manual · ")) return `${t("Manual")} · ${trigger.slice("manual · ".length)}`;
  switch (trigger) {
    case "": return "";
    case "scheduled": return t("Scheduled");
    case "manual": return t("Manual");
    case "startup": return t("Server start");
    case "upgrade": return t("Mangarr update");
    case "series-add": return t("Title added");
    case "series-edit":
    case "editor": return t("Title edited");
    case "series-profile":
    case "profile-updated": return t("Profile changed");
    case "source-linked": return t("Source linked");
    case "merged": return t("Titles merged");
    case "preview": return t("Preview");
    case "request":
    case "requests": return t("By request");
    case "import":
    case "upload":
    case "imported-read-state": return t("Import");
    case "chapter-imported": return t("Chapter downloaded");
    case "files-moved": return t("Files moved");
    case "diskscan": return t("Disk scan");
    case "restore":
    case "recycle-restore": return t("Restored");
    case "retry": return t("Retry");
    case "reader": return t("Reading");
    case "after-sync":
    case "live-read-sync": return t("Reader sync");
    case "account":
    case "account-added": return t("Account added");
    case "modules-changed": return t("Settings changed");
    case "worker-online": return t("Worker connected");
    case "resumed": return t("Processing resumed");
  }
  return label(words(trigger));
}

/** chapterState reads a chapter's state; an imported chapter is one that was downloaded. */
export function chapterState(state: string): string {
  switch (state) {
    case "missing": return t("missing");
    case "queued": return t("queued");
    case "downloading": return t("downloading");
    case "processing": return t("processing");
    case "imported": return t("downloaded");
    case "cleaned": return t("cleaned up");
    case "failed": return t("failed");
  }
  return state;
}

/** seriesStatus reads a title's publication status: "ongoing" → "Ongoing". */
export const seriesStatus = (status: string) => label(words(status));

/** formatName reads a title's format: "oneshot" → "One-shot". */
export const formatName = (format: string) => (/^one[ _-]?shot$/i.test(format) ? t("One-shot") : label(words(format)));

/** backupType reads how a backup was made. */
export const backupType = (type: string) => label(words(type));

/** workerJob reads the kind of work a worker does: "download", "encode". */
export const workerJob = (kind: string) => label(kind);

/** capabilityName reads what a module can do: "externalLookup" → "External lookup". */
export const capabilityName = (name: string) => label(words(name));
