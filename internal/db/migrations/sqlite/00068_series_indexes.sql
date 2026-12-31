-- +goose Up
-- A series' page, its source checks and its removal look these up by series;
-- without an index each of them read the whole table.
CREATE INDEX chapter_releases_series ON chapter_releases (series_id);
CREATE INDEX chapter_files_series ON chapter_files (series_id);

-- +goose Down
DROP INDEX chapter_files_series;
DROP INDEX chapter_releases_series;
