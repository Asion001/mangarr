-- +goose Up
-- Who asked for a download or processing job, and how (requested_via:
-- manual, reading, request, apikey, auto; empty for older rows). Commands
-- carry it to the jobs they queue, history keeps it after the job is gone.
ALTER TABLE download_jobs ADD COLUMN requested_by INTEGER;
ALTER TABLE download_jobs ADD COLUMN requested_via TEXT NOT NULL DEFAULT '';
ALTER TABLE commands ADD COLUMN requested_by INTEGER;
ALTER TABLE commands ADD COLUMN requested_via TEXT NOT NULL DEFAULT '';
ALTER TABLE history ADD COLUMN requested_by INTEGER;
ALTER TABLE history ADD COLUMN requested_via TEXT NOT NULL DEFAULT '';

-- +goose Down
ALTER TABLE history DROP COLUMN requested_via;
ALTER TABLE history DROP COLUMN requested_by;
ALTER TABLE commands DROP COLUMN requested_via;
ALTER TABLE commands DROP COLUMN requested_by;
ALTER TABLE download_jobs DROP COLUMN requested_via;
ALTER TABLE download_jobs DROP COLUMN requested_by;
