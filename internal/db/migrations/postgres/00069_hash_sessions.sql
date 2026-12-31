-- Session cookies were stored as they are; keep only their hash. The cookies
-- people have still match, so nobody is signed out. SQLite has no sha256:
-- its half is hashSessions in internal/db/hash_sessions.go.
-- +goose Up
UPDATE sessions SET id = encode(sha256(convert_to(id, 'UTF8')), 'hex');
