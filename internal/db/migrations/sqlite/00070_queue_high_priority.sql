-- +goose Up
-- High priority: everything else pauses while these run. Comparisons of
-- upscale models are queue entries too; one may be there next to its
-- chapter's own download or processing. reading marks the entries that have
-- it only while someone reads the chapter: they go before the others.
ALTER TABLE download_jobs ADD COLUMN high_priority BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE download_jobs ADD COLUMN reading BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE download_jobs ADD COLUMN comparison_id TEXT NOT NULL DEFAULT '';
ALTER TABLE worker_tasks ADD COLUMN high_priority BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE worker_tasks ADD COLUMN reading BOOLEAN NOT NULL DEFAULT FALSE;
DROP INDEX download_jobs_active_chapter;
CREATE UNIQUE INDEX download_jobs_active_chapter ON download_jobs (chapter_id) WHERE status IN ('queued', 'paused', 'downloading', 'processing', 'importing') AND kind <> 'compare';

-- +goose Down
DELETE FROM download_jobs WHERE kind = 'compare';
DROP INDEX download_jobs_active_chapter;
CREATE UNIQUE INDEX download_jobs_active_chapter ON download_jobs (chapter_id) WHERE status IN ('queued', 'paused', 'downloading', 'processing', 'importing');
ALTER TABLE worker_tasks DROP COLUMN reading;
ALTER TABLE worker_tasks DROP COLUMN high_priority;
ALTER TABLE download_jobs DROP COLUMN comparison_id;
ALTER TABLE download_jobs DROP COLUMN reading;
ALTER TABLE download_jobs DROP COLUMN high_priority;
