-- +goose Up
-- Storages get a kind: "local" (a folder on this server, its root) or "s3"
-- (a bucket; root is the path its keys start under, "/" for buckets that
-- keep whole paths as keys). One storage is the primary; storages from
-- storage.json are managed_by "file". The local disk storage is made, and
-- root folders without a storage are given one, when the server starts.
ALTER TABLE storages ADD COLUMN kind TEXT NOT NULL DEFAULT 's3';
ALTER TABLE storages ADD COLUMN root TEXT NOT NULL DEFAULT '/';
ALTER TABLE storages ADD COLUMN is_primary BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE storages ADD COLUMN managed_by TEXT NOT NULL DEFAULT '';

-- +goose Down
ALTER TABLE storages DROP COLUMN managed_by;
ALTER TABLE storages DROP COLUMN is_primary;
ALTER TABLE storages DROP COLUMN root;
ALTER TABLE storages DROP COLUMN kind;
