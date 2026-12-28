import type { components } from "../api/schema";
import { relative } from "./format";
import { t } from "./i18n/core";

type By = components["schemas"]["JobRequester"];

/** requesterName is who asked for a job, in words. */
export function requesterName(by?: By): string {
  switch (by?.kind) {
    case "user": return by.name || t("Someone");
    case "other": return t("Someone else");
    case "deleted": return t("Deleted user");
    case "admin": return t("Admin");
    case "apikey": return t("API key");
    case "auto": return t("Automatic");
    default: return t("Not recorded");
  }
}

/** how is the way they asked, when it wasn't a button press. */
export const how = (by?: By) => (by?.via === "reading" ? t("while reading") : by?.via === "request" ? t("by request") : "");

/** asked is when, and how: "12 minutes ago, while reading". */
export const asked = (by: By | undefined, at: string) => [relative(at), how(by)].filter(Boolean).join(", ");

/** Requester names a person in the normal color and anything else quietly. */
export function Requester({ by }: { by?: By }) {
  return <span className={by?.kind === "user" ? "text-fg" : "text-muted"}>{requesterName(by)}</span>;
}
