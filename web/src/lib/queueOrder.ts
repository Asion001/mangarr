import type { Job } from "../api/client";
import { t } from "./i18n/core";

export const isPending = (job: Pick<Job, "status">) => job.status === "queued" || job.status === "paused";
export const isRunning = (job: Pick<Job, "status">) => ["downloading", "processing", "importing"].includes(job.status);

/** section is which part of the queue a job is in; see sections. */
export const section = (job: Pick<Job, "status">) => (job.status === "failed" ? 0 : isRunning(job) ? 1 : 2);
export const sections = () => [t("Needs attention"), t("Now"), t("Up next")];
