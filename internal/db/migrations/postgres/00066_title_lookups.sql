-- +goose Up
-- What a metadata provider says about titles that aren't in the library
-- (Discover's popular ones), by normalized title. info is null when no
-- provider has the title. A cache: rows are looked up again when old.
CREATE TABLE title_lookups (
    title_key TEXT PRIMARY KEY,
    info jsonb,
    fetched_at timestamp with time zone NOT NULL
);

-- +goose Down
DROP TABLE title_lookups;
