-- +goose Up
-- Importing another Mangarr server's library: how to reach that server while
-- its chapter files are copied, and the files still to copy.
ALTER TABLE imports ADD COLUMN remote_url TEXT NOT NULL DEFAULT '';
ALTER TABLE imports ADD COLUMN remote_key TEXT NOT NULL DEFAULT '';
ALTER TABLE imports ADD COLUMN copy_paused BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE import_files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    import_id INTEGER NOT NULL REFERENCES imports (id) ON DELETE CASCADE,
    series_id INTEGER NOT NULL REFERENCES series (id) ON DELETE CASCADE,
    chapter_id INTEGER NOT NULL REFERENCES chapters (id) ON DELETE CASCADE,
    remote_id INTEGER NOT NULL,
    size INTEGER NOT NULL DEFAULT 0,
    file TEXT NOT NULL,
    state TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    error TEXT NOT NULL DEFAULT '',
    updated_at TIMESTAMP NOT NULL
);
CREATE UNIQUE INDEX import_files_chapter ON import_files (import_id, chapter_id);
CREATE INDEX import_files_state ON import_files (import_id, state);
CREATE INDEX import_files_series ON import_files (series_id, state);

-- +goose Down
DROP TABLE import_files;
ALTER TABLE imports DROP COLUMN copy_paused;
ALTER TABLE imports DROP COLUMN remote_key;
ALTER TABLE imports DROP COLUMN remote_url;
