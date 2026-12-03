-- +goose Up
-- Age ratings are gone: groups no longer limit titles by rating. Hidden
-- genres stay.
ALTER TABLE groups DROP COLUMN max_rating;

-- +goose Down
ALTER TABLE groups ADD COLUMN max_rating TEXT NOT NULL DEFAULT '';
