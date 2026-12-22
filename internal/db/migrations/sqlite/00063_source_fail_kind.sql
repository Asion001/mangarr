-- +goose Up
-- What a source's failed check means: the title is gone from the site, or the
-- site shows it to signed-in accounts only.
ALTER TABLE series_sources ADD COLUMN fail_kind TEXT NOT NULL DEFAULT '';

-- +goose Down
ALTER TABLE series_sources DROP COLUMN fail_kind;
