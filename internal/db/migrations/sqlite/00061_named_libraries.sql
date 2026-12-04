-- +goose Up
-- Root folders become libraries: a name, the languages they take (none
-- listed: any language) and whether each language gets its own subfolder.
-- A folder with one language takes that language; the automatic folder (*)
-- takes any language in subfolders, and the language folders it made merge
-- into it: their series keep their files, their path now starting with the
-- language. A made folder with its own access list or storage stays a
-- library of its own. Names are filled in when the server starts.
ALTER TABLE root_folders ADD COLUMN name TEXT NOT NULL DEFAULT '';
ALTER TABLE root_folders ADD COLUMN languages TEXT NOT NULL DEFAULT '[]';
ALTER TABLE root_folders ADD COLUMN language_folders BOOLEAN NOT NULL DEFAULT FALSE;
UPDATE root_folders SET language_folders = TRUE WHERE language = '*';
UPDATE root_folders SET languages = json_array(LOWER(language)) WHERE language NOT IN ('', '*');

CREATE TABLE library_merge AS
SELECT c.id AS child, a.id AS parent, c.language AS lang
FROM root_folders AS c JOIN root_folders AS a ON a.language = '*' AND c.path = RTRIM(a.path, '/') || '/' || c.language
WHERE c.language NOT IN ('', '*') AND c.managed_by = '' AND NOT c.restricted AND NOT a.restricted
    AND c.storage_id IS a.storage_id
    AND NOT EXISTS (SELECT 1 FROM library_access AS e WHERE e.root_folder_id IN (a.id, c.id));
UPDATE series SET
    path = (SELECT m.lang FROM library_merge AS m WHERE m.child = series.root_folder_id) || '/' || path,
    root_folder_id = (SELECT m.parent FROM library_merge AS m WHERE m.child = series.root_folder_id)
WHERE root_folder_id IN (SELECT child FROM library_merge);
-- a merged folder's catalog order becomes its language's, unless that has one
UPDATE source_priority_lists SET scope = 'language:' || (SELECT LOWER(m.lang) FROM library_merge AS m WHERE 'library:' || m.child = source_priority_lists.scope)
WHERE scope IN (SELECT 'library:' || child FROM library_merge)
    AND NOT EXISTS (SELECT 1 FROM source_priority_lists AS l, library_merge AS m
        WHERE 'library:' || m.child = source_priority_lists.scope AND l.scope = 'language:' || LOWER(m.lang));
DELETE FROM source_priority_lists WHERE scope IN (SELECT 'library:' || child FROM library_merge);
-- imports that pointed at a merged folder go to its library
UPDATE imports SET options = json_set(options, '$.rootFolderId',
    (SELECT m.parent FROM library_merge AS m WHERE m.child = json_extract(imports.options, '$.rootFolderId')))
WHERE json_extract(options, '$.rootFolderId') IN (SELECT child FROM library_merge);
DELETE FROM root_folders WHERE id IN (SELECT child FROM library_merge);
DROP TABLE library_merge;
ALTER TABLE root_folders DROP COLUMN language;

-- +goose Down
ALTER TABLE root_folders ADD COLUMN language TEXT NOT NULL DEFAULT '';
UPDATE root_folders SET language = '*' WHERE language_folders;
UPDATE root_folders SET language = json_extract(languages, '$[0]') WHERE NOT language_folders AND json_array_length(languages) > 0;
ALTER TABLE root_folders DROP COLUMN language_folders;
ALTER TABLE root_folders DROP COLUMN languages;
ALTER TABLE root_folders DROP COLUMN name;
