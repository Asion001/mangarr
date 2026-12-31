# Discover shelf API

`GET /api/v1/discover` retains its existing response and limits. The additional
`GET /api/v1/discover/{shelf}` accepts `recommendations`, `recently-updated` or
`popular`. It requires the same signed-in access as Discover.

## Web browsing

Each Discover shelf has a **See all** link to `/discover/{shelf}`. The page is
built from the same parts as the library: a search with typed filters, a
**Filters** panel, a sort button, and covers or a table. Filters are part of the
search text (`status=ongoing genre=action;drama score>7`) and go to the server as
`q`; the panel offers the values the first page lists in `options`.

The next page loads as the end of the list approaches, and empty pages with a
continuation are followed on their own. Failed requests can be retried without
discarding loaded titles. An expired cursor offers **Restart browsing**, which
requests a fresh first page. Sources that did not answer are named behind one
line above the list, with a button to ask them again.

Popular can't be searched on the server: words typed there look through the
titles loaded so far, loading stops meanwhile, and **Load more** goes on by hand.

The chosen view, columns and sort are saved to the account for each kind of
device. Filters are remembered in the browser per account and shelf; the address
holds the search text (`?q=`), which wins over what is remembered. Older links
with `lang`, `genre`, `tag`, `tagId`, `format`, `status`, `source`, `inLibrary`
or `rootFolderId` are turned into the text; their `sort` is ignored.

Responses contain `library` (existing `DiscoverLibraryItem` cards), `popular`
(existing `DiscoverSourceItem` cards), `sourceErrors`, and optional `nextCursor`.
Library shelves add `total`, how many titles were found. The first page adds
`options`: the languages, genres, sources, libraries and tags filters can be set to.
Only the array for the requested shelf contains cards. Source cards retain the
module/source/URL/engine identity and signed thumbnail; local cards retain the
series ID and reader counts. Existing Add, Request and Read endpoints retain
their own permissions.

## Queries

| Query | Library shelves | Popular |
| --- | --- | --- |
| `lang` | Exact language, case-insensitive | Catalog language; includes multi-language catalogs, defaults to configured languages |
| `genre`, `tag` | Exact metadata genre/tag, case-insensitive | Unsupported |
| `tagId` | Library tag ID | Unsupported |
| `format` | `manga`, `manhwa`, `manhua` | Unsupported |
| `status` | `unknown`, `ongoing`, `completed`, `hiatus`, `cancelled` | Unsupported |
| `source` | Linked catalog key `moduleId:sourceId` | Narrows active, prioritized catalogs to that key |
| `inLibrary` | `true` keeps all candidates; `false` returns none | `true`/`false` match membership in the caller's visible library |
| `rootFolderId` | Restricts series | Restricts membership matching and selects catalog priorities |
| `q` | Words in titles and alternative titles, and the filters `status`, `genre` (genres and tags), `format`, `language`, `library`, `source`, `tag`, `score`, `year`, `added` (days) | The filters `language`, `source`, `added` (`yes`/`no`) and `library`; words return **400** |
| `sort` | See below | `popularity` (default), `recently-updated` |
| `order` | `asc` or `desc` turns the sort around; not with `recommended` | Unsupported |
| `pageSize` | 1–100, default 50 | 1–100, default 50 |
| `cursor` | Opaque continuation | Opaque continuation |

Library sorts are `recently-updated` (series/chapter modification time), `newest`
(library added time), `title` (case-insensitive ascending) and `rating` (best
first; titles without a score come last in either direction). Recommendations
also supports `recommended`, its default personalized genre/follow ranking.
Recently updated defaults to `recently-updated`. Ties use title and series ID.
Library popularity is unsupported because no popularity metric is stored.
Library shelves require at least one chapter, and recommendations excludes
series the caller has started.

Popular traverses catalogs in priority order, using each provider's Popular or
Latest pages. Catalogs without Latest support are reported in `sourceErrors`
and skipped for `recently-updated` sorting. It does not impose a global rank
across catalogs. Source browse
responses lack genre/tag, format, status and dates and cannot request global
newest/title ordering. Unsupported filter/sort combinations return **400**;
invalid enum values and page sizes return **422**.

The existing `HideNSFW` source setting always applies, with no query override.
As with the combined Discover endpoint, it hides source catalogs, not local
library metadata. Library visibility follows account root/tag scope, including
the existing manager/admin bypass. Popular membership uses visible title and
alternative-title matches (including series without chapters); a hidden series
never contributes its ID or causes `inLibrary=true` to match. Catalog language
selection does not limit membership matching to that language.

## Continuation and stability

Start, for example, with
`/api/v1/discover/recommendations?genre=Adventure&sort=newest&pageSize=25`.
Repeat the filters and sort with the returned `cursor`; `pageSize` may change.
Stop when `nextCursor` is absent. Only library shelves
have a total count.

Cursors keep immutable state in the existing bounded memory cache for up to
15 minutes. They are bound to the caller, permissions, normalized query and
catalog generation. A mismatched cursor returns **400**. Expiration, eviction
or restart returns **410**; restart without a cursor. Cache capacity failure
returns **503** rather than silently truncating the shelf.

Library order is snapshotted as series IDs. Inserts and sort-field changes do
not shift the traversal. Each page reevaluates visibility, filters and current
reader counts, so deleted, hidden or newly started recommendations can disappear.
This reuses the existing reading service's full library aggregation; it does
not yet provide SQL-level paging of that aggregation. Latest chapter details
are loaded only for the returned recently-updated page.

Popular retains unconsumed source page entries and deduplicates normalized
titles across the traversal. Provider page numbers still mean upstream
reordering can omit titles between fetched pages. Each request fetches at most
eight source pages with an eight-second browse budget. Filtering can produce an
empty response with a continuation; clients must follow `nextCursor` even then.
A failed catalog appears in `sourceErrors` and is skipped so other catalogs can
still contribute. Restart the shelf to retry failed catalogs.
