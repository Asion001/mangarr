-- +goose Up
-- A user picks the edition languages they read, in order: the same in every
-- library, or per library. Other languages are hidden for them.
ALTER TABLE users ADD COLUMN languages JSONB NOT NULL DEFAULT '[]';
ALTER TABLE users ADD COLUMN library_languages JSONB NOT NULL DEFAULT '{}';
ALTER TABLE users ADD COLUMN languages_per_library BOOLEAN NOT NULL DEFAULT FALSE;

-- +goose Down
ALTER TABLE users DROP COLUMN languages_per_library;
ALTER TABLE users DROP COLUMN library_languages;
ALTER TABLE users DROP COLUMN languages;
