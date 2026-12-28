-- +goose Up
-- Who added a title, and how (added_via: manual, reading, request, apikey,
-- auto; empty for titles from before this was recorded).
ALTER TABLE series ADD COLUMN added_by INTEGER;
ALTER TABLE series ADD COLUMN added_via TEXT NOT NULL DEFAULT '';

-- +goose Down
ALTER TABLE series DROP COLUMN added_via;
ALTER TABLE series DROP COLUMN added_by;
