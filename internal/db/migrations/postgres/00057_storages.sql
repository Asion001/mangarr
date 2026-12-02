-- +goose Up
-- Saved S3-compatible storages a root folder can be kept on (NULL storage:
-- the default, which is the local disk or the MANGARR_S3_* bucket). The
-- secret key is kept encrypted with the instance secret.
CREATE TABLE storages (
    id bigserial PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    endpoint TEXT NOT NULL DEFAULT '',
    public_endpoint TEXT NOT NULL DEFAULT '',
    region TEXT NOT NULL DEFAULT '',
    bucket TEXT NOT NULL,
    prefix TEXT NOT NULL DEFAULT '',
    access_key TEXT NOT NULL,
    secret_key_enc TEXT NOT NULL,
    path_style boolean NOT NULL DEFAULT true,
    created_at timestamp with time zone NOT NULL,
    updated_at timestamp with time zone NOT NULL
);
ALTER TABLE root_folders ADD COLUMN storage_id bigint REFERENCES storages (id);

-- +goose Down
ALTER TABLE root_folders DROP COLUMN storage_id;
DROP TABLE storages;
