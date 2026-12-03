-- +goose Up
-- Who sees a library is set on the library: everyone, or only the groups
-- and users in library_access, each optionally limited to some languages.
-- Groups' root-folder lists become access entries so nobody sees more or
-- less than before: a folder some group was limited to becomes restricted,
-- open to the groups that listed it and to every group without a limit.
ALTER TABLE root_folders ADD COLUMN restricted BOOLEAN NOT NULL DEFAULT FALSE;
CREATE TABLE library_access (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    root_folder_id INTEGER NOT NULL REFERENCES root_folders (id) ON DELETE CASCADE,
    group_id INTEGER REFERENCES groups (id) ON DELETE CASCADE,
    user_id INTEGER REFERENCES users (id) ON DELETE CASCADE,
    languages TEXT NOT NULL DEFAULT '[]',
    created_at TIMESTAMP NOT NULL
);
CREATE UNIQUE INDEX library_access_group ON library_access (root_folder_id, group_id) WHERE group_id IS NOT NULL;
CREATE UNIQUE INDEX library_access_user ON library_access (root_folder_id, user_id) WHERE user_id IS NOT NULL;

UPDATE root_folders SET restricted = TRUE WHERE id IN (
    SELECT CAST(j.value AS INTEGER) FROM groups AS g, json_each(g.root_folders) AS j WHERE g.builtin <> 'admins');
INSERT INTO library_access (root_folder_id, group_id, languages, created_at)
SELECT rf.id, g.id, '[]', CURRENT_TIMESTAMP
FROM root_folders AS rf, groups AS g
WHERE rf.restricted AND g.builtin <> 'admins' AND (
    json_array_length(g.root_folders) = 0
    OR EXISTS (SELECT 1 FROM json_each(g.root_folders) AS j WHERE CAST(j.value AS INTEGER) = rf.id));
ALTER TABLE groups DROP COLUMN root_folders;

-- +goose Down
ALTER TABLE groups ADD COLUMN root_folders TEXT NOT NULL DEFAULT '[]';
DROP TABLE library_access;
ALTER TABLE root_folders DROP COLUMN restricted;
