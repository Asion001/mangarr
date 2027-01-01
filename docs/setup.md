# Setup guide

This guide assumes Docker Compose on one host, with the library on a folder
that mangarr writes and a reader server such as Komga reads, and optionally a
reverse proxy in front ([reverse-proxy.md](reverse-proxy.md)).

## 1. Folders and permissions

Pick a folder for the library, e.g. `/data/storage/manga`. mangarr
writes there (read-write); Komga/Kavita only read it (`:ro`). Run mangarr and
the reader server with the same UID/GID (`user: "1000:1000"`) and keep the
default file mode `0664` / dir mode `0775`.

mangarr writes each CBZ as `<name>.cbz.partial` inside the series folder and
renames it when complete, so readers never see half-written files and no
cross-mount moves are needed.

## 2. Services

Start from [docker/compose.example.yml](../docker/compose.example.yml):

- **mangarr** — `/config` volume + the library.
- **suwayomi** (optional) — only for catalogs mangarr doesn't speak itself.
  It is no longer required: mangarr has sites of its own (see §4). If you do run it,
  pin the tested version (`v2.3.2243`), keep its web UI off and don't publish
  its port: extensions run as code inside it, and it doesn't need the library.
  `JAVA_TOOL_OPTIONS=-Xmx512m` + `mem_limit: 1g` keeps it around 400–700 MB.
  Only enable `KCEF_ENABLED` (Chromium WebView) if a source you need requires
  it (+ a few hundred MB RAM).
- **flaresolverr** (optional) — or reuse one you already run (or Byparr).
  Only sites behind a browser check need it.
- **komga** (or kavita) — library mounted read-only.
- **workers** (optional) — other machines that download, upscale or
  re-encode; see §12.

Behind a reverse proxy, route only mangarr (and Komga) publicly; mangarr has its own
login and API key. With an auth proxy in front you may set
`MANGARR_AUTH_DISABLED=true`.

Let the proxy terminate TLS: browsers only use HTTP/2 over HTTPS, and it's
worth having — over plain HTTP/1.1 a browser opens about six connections per
site and the live-updates stream holds one of them, which the reader feels
when it loads pages. mangarr itself speaks HTTP/1.1 and cleartext HTTP/2
(h2c), so Traefik, Caddy and nginx can forward either.

## 3. First run

1. Create the admin account in the UI. The Series page then shows a setup
   checklist that does steps 2, 3 and 5 in place; the settings pages below
   do the same with every option.
2. Settings → Media management → add a library (see *Libraries* below). Keep the default
   naming `{Series Title} Ch.{Chapter:0000}`; don't put scanlator, source or
   volume in file names.
3. Settings → Source modules → add *mangarr sources*: the
   23 sites mangarr talks to itself (MangaDex, MANGA Plus, Weeb Central,
   MangaFire, MangaLib, … see §4). Set *FlareSolverr URL* only if a site you use is behind a
   browser check. For anything else, add *Suwayomi*: URL
   `http://suwayomi:4567`, *Use FlareSolverr* on, URL
   `http://flaresolverr:8191`. "Manage Suwayomi settings" turns off
   Suwayomi's own updater and auto-download (mangarr schedules everything).
   Press **Test**.
4. Sources → My catalogs → drag the catalogs you want searched first to the
   top, and open a catalog's settings (its ⋯ menu → *Catalog settings…*) for
   what it offers: the language its titles come in, which of its servers to
   read pages from, whether to include adult titles. With Suwayomi, Sources →
   Add catalogs installs more (and asks which of an extension's languages to
   turn on).
5. Settings → Metadata → *AniList* (and *Shikimori* for Russian titles and
   synopses, *MangaUpdates* for manhwa, manhua and novels AniList lacks,
   *MangaDex* for Ukrainian and other localized titles, *Kitsu* as another
   fallback, *MangaLib* for its readers' scores and Russian titles).
6. Settings → Library servers → *Komga*:
   - URL `http://komga:25600`, an **admin** API key (Komga → Account →
     API keys).
   - Path mapping if the paths differ, e.g. `/data/manga` → `/manga`.
   - Komga has no file watcher; mangarr triggers the scan (debounced 30 s).
   - In Komga's library settings, enable "Empty trash after scan" if you use
     cleanup.
7. Settings → Notifications → *Messenger bots*: a Telegram and/or Discord
   bot for people's own messages (§7), and broadcast targets for the admin.

## 4. Sources: where chapters come from

mangarr speaks to 23 sites itself, with no extension engine in between:
MangaDex, MANGA Plus, MangaFire, MangaDot, Manga Ball, OniSaga, XCOMIC (one
catalog per language each), Weeb Central, Atsumaru, MangaTaro, MangaCloud,
MangaKatana, VyvyManga, LikeManga, MangaK, KaliScan, MangaHub, Mangakakalot,
Manganato, Scans.gg, Dynasty Scans, and MangaLib and Senkuro in Russian.
Catalog ids match the Mihon/Keiyoushi extensions for the same sites, so a Mihon
backup links straight to them. That is the *mangarr sources* module, and it
needs nothing running beside it. Suwayomi is still
there for everything else, and the two live side by side: a series can have
links to both.

- **Catalog order.** Sources → My catalogs lists the catalogs that are on, in
  search order, with how many series use each and whether their links work
  (failing links, a pause after 429s with *Resume now*). Catalogs that are
  off are folded away underneath. Searches go top-down; downloads prefer the
  sources a series already has, in the order they were linked.
- **A catalog's own settings** are in its ⋯ menu, with its request speed:
  the language its titles come in, which of its page servers to read from,
  whether adult titles are included — whatever that site offers.
- **An account for a site that hides titles.** Without one a catalog is read
  as a guest. MangaLib hides some titles from guests; System → Status and the
  catalog's row then say how many of your series need an account. An admin
  signs in once for the whole server, in the catalog's settings. The account is
  used as little as possible: everything is read as a guest, and only the
  titles MangaLib hides are read with the account (their details and chapters,
  and page lists a guest can't read). A removed title can look hidden, so the
  account asks for one about once a day. Guests aren't told when a search leaves a title out, so the
  account searches once more when no result has exactly the name searched for;
  MangaLib as a metadata provider does that only for searches a person makes.
  Chapters the account has bought aren't read unless the title is hidden.
  To sign in: sign in at
  mangalib.me in a computer browser, open the developer tools (F12) →
  Application (Storage in Firefox) → Local Storage, and paste the value of
  `auth`. mangarr keeps only the access token from it, in a file of the data
  folder that only the server's user can read, and sends it to MangaLib's API
  alone, not to its image servers or to workers. It is never shown again.
  Backups include it, like the other modules' keys.
  When it expires, Status says so once and MangaLib works as a guest until
  you sign in again.
- **Search defaults** (the languages searched, hiding NSFW catalogs) are in
  Settings → Search & throttling.
- **Sites behind a browser check** need FlareSolverr; set its address on the
  module (Settings → Source modules → *mangarr sources*). Sites that don't
  need it never pay for it.
- **Throttling**: Settings → Search & throttling sets how gently sites are
  read (*Fast*, *Normal*, *Gentle*, overridable per catalog). Sites that
  answer with 429 or Cloudflare errors are paused on their own, from 5 minutes
  doubling up to 2 hours.

### Libraries

A library is a named folder on a storage (Settings → Media management →
**Libraries**): for example *Manga* at `manga`, *Webtoons* at `webtoons` and
*Adult* at `adult`. Each one has:

- **Languages**: *Any language* takes titles in every language; otherwise it
  takes only the languages listed. *Subfolder per language* keeps each
  language in its own folder (`manga/en/<Series>`, `manga/ja/<Series>`).
- **Who sees it**: everyone, or only the groups and users listed, each
  optionally limited to some languages. There is no adult flag: an adult
  library is a library only some people see.

When you add a title or a language edition, you pick the library among those
that take its language; Language defaults (below) choose the one picked
first. A title may be in several libraries (an English edition in *Manga*,
a Korean one in *Webtoons*): Library check lists them, to keep, merge or move.

**The languages you read**: My account → *Languages* picks the edition
languages each person reads, in order, for every library or per library.
Editions in other languages are hidden for them, within what their access
allows; the order is also how reading apps choose an edition, unless a
device sets its own. Administrators and people who manage the library still
see every language.

### Priorities per language and library

The catalog order is the global default. On Sources → My catalogs, **Order
for** picks one language or one library to give its own order (the
library order wins over the language order); catalogs not listed keep their
global place, and *Use the global order* drops it again. Series added
afterwards inherit it. Series that already have their own order keep it; the
banner above the list shows how many, and **Review…** switches them to the
shared order, which changes only the order: it links no source and starts no
download.

Settings → Search & throttling → **Language defaults** sets, per language,
which catalogs an added series gets, and its library, profile and reading
direction.

### One title, several languages

A series in English and the same series in Russian are two series in mangarr,
each with its own folder, files and sources. **Language editions** on a
series page groups them under one title: the library shows the work once,
and reading progress, reading statuses, the cover and the facts are shared by
its editions, so a chapter read in one language counts in the other.
*Separate edition* undoes it.

### Metadata

Settings → Metadata lists the providers (AniList, MangaUpdates, MangaDex,
Kitsu, Shikimori, MangaLib) in priority order; the first one is the **primary**.
Searches ask them one at a time by priority, and a title's fields are merged
from every provider it is linked to, with your own edits locked.

- **The Metadata window** on a title page changes the match, or picks the
  cover (MangaDex volume covers too), description, genres and tags, title,
  status or year from any linked provider. Picks are locked so
  a refresh keeps them; *Back to automatic* hands them back.
- **Ratings**: each provider's community score is kept on the title, and
  Settings → Metadata picks the score the library shows (the providers'
  average, the primary's, one you pick such as MangaLib, or none), optionally
  written to ComicInfo. Titles not linked to the picked provider yet are looked
  up there by name at their next daily refresh, or taken from the MangaLib
  source they follow. MangaLib hides many titles (18+, licensed) from guests:
  sign its catalog in (Sources) to get their scores too. Sorting by rating
  ranks a high score from few votes a bit lower, compared with how many votes
  that provider's titles usually get; the score shown stays the provider's.
- **Library check** (in the menu) finds duplicate titles, titles without
  metadata, titles linked only to lower providers (with what the primary
  has for them, to move them over in a batch), and titles kept in several
  libraries. Those are allowed and never merged by themselves: keep them,
  keep one copy, or move both into one library.
- While NSFW is hidden (Settings → Search & throttling), adult titles are
  left out of metadata searches, matches and recommendations too.

### A backup source for a whole library

A series with a single source stalls whenever that source does. Select series
in the library (Select → pick them, or select all) and use **Sources…** in the
bar at the bottom:

- *Add as a fallback source* looks each series up at the catalog by title and
  links it **last**, so downloads keep preferring what the series already has.
- **Preview** first: it reports what it found for each series, how sure the
  match is, and why the rest were skipped. Applying runs as a command, since a
  search per series takes a while.
- The same action removes a catalog from the selection, or switches it off
  without unlinking it.

### Moving a library off Suwayomi

Sources → **Switch engine…** moves existing links from one source module to
another. A link moves when both modules know the catalog by the same id —
which is the case wherever a site is built in under the id its Keiyoushi
extension has, so MangaDex links move as they are. Preview shows, catalog by
catalog, what moves and what stays; nothing is re-matched and no file is
touched. Catalogs the new module doesn't have stay where they are, and a site
it has under a *different* id says so: those have to be linked again by hand.

## 5. Reading apps

There are two ways to read.

**Straight from mangarr (recommended).** mangarr has a Komga-compatible API.
Komga apps connect to mangarr as if it were a Komga server, and see **every
series and every chapter mangarr knows**, downloaded or not. Chapters that
aren't downloaded are streamed from the source; opening one also queues its
download. Progress syncs both ways.

1. Settings → **Reading apps** → *Allow Komga apps to connect*. The API
   listens on its own port, `25600` like Komga (`MANGARR_KOMGA_LISTEN`).
   Publish it, e.g. `"25601:25600"` when Komga already uses 25600 on the
   host, and set *Address apps should use* to the address the apps reach.
2. **Add device** for each app (here, or by each person under **My account →
   Apps & servers**). Each one gets its own API key, so you can see
   what every device synced and revoke one without the others. Apps that only
   ask for a username and password (Paperback) take any username with the
   key as the password.
3. Connect the apps (the page has step-by-step guides with your address):

| App | How | Progress |
|---|---|---|
| Mihon (Android) | Komga extension (Keiyoushi repo): address + API key | Enable **Komga** under Settings → Tracking → enhanced services. Syncs finished chapters. |
| KMReader (iPhone, iPad) | Add server: address + API key, or username and password | Page by page, live updates. Downloaded chapters can be saved offline. |
| Paperback (iPhone, iPad) | Komga extension: address, any username and a device key as the password (or your mangarr login) | Finished chapters, through its Komga tracker |
| KOReader | Add the `/opds` catalog; set its sync server to the mangarr address | Page progress through mangarr's KOReader sync server |

For Mihon there is a shortcut: **My account → Apps & servers → Mihon → Set up Mihon
from a backup** downloads a backup that restores your library with the
extension already configured. See [Reading in Mihon](mihon.md).

Each device key belongs to the account that made it, so everyone's progress
stays their own; keys made before accounts existed (and the API key) use the
first administrator's progress. What every device reports is logged under
My account → Apps & servers → *Progress reports*, in the menu of *Your devices* (administrators see anyone's in Settings →
Users & groups), next to what Komga and Kavita report. mangarr passes every change on to
the library servers, so Komga's own web reader stays up to date too. It
never lowers progress, except when you mark a chapter unread in an app.

*Read ahead* (on by default) downloads the next 3 chapters after the
furthest one a reader has started, in any app or library server, even in
series that aren't monitored. Those already downloaded that the profile
would still upscale or re-encode (§11) are processed first, ahead of the
background backlog, even when they're from before processing was turned on.
The Series page shows a **Continue reading**
row with the next chapter of each series in progress. The apps get the same
list as *On deck* and as a *Continue reading* read list.

**Through Komga or Kavita.** Apps can also read the library through Komga
or Kavita. They then only see downloaded chapters:

| App | How |
|---|---|
| Mihon (Android) | Komga extension (Keiyoushi repo); Komga tracker syncs progress |
| Paperback (iOS/iPad) | built-in Komga source |
| Tachimanga (iOS) | Komga |
| Panels / Chunky | OPDS `http://komga:25600/opds/v1.2/catalog` (Panels also has a Komga integration) |

**KOReader directly from mangarr.** Enable **Settings → Reading apps → Allow
Komga apps to connect** (the same listener serves OPDS and the Komga API), then
add `http://<mangarr-host>:25600/opds` as a catalog in KOReader (the same steps are under **My account → Apps & servers → KOReader**). Sign in with
your mangarr username and a reading-app device key. The catalog shows only the
libraries and series your account can access. Open a chapter to download its
CBZ; AVIF and JPEG XL pages are converted to JPEG for the downloaded copy.
JPEG XL decoding needs `djxl` (included in the full Docker image).

For progress sync, set KOReader's custom progress sync server to
`http://<mangarr-host>:25600`, then log in with your mangarr username and a
reading-app device key. Create a fresh device key after upgrading to a version
with KOReader sync support; KOReader sends the MD5 of the entered key, and
mangarr stores a verifier for keys issued after that version. Keep that key
private like a password. `/users/create` is disabled because accounts belong
to mangarr.

Leave KOReader's document matching on the default **Binary** method: each CBZ
downloaded from this catalog registers KOReader's partial-file MD5 against its
chapter for your account. **Filename** matching is not supported. Sync stores
KOReader's page number and percentage as chapter read progress. Other files
that were not downloaded through this OPDS catalog have no automatic
chapter mapping.

**CrossPoint Reader (2.0 and later).** CrossPoint's SD-card plugin reads
straight from mangarr. Download `http://<mangarr-host>:25600/crosspoint/plugin.zip`,
unzip it into `/plugins` on the reader's SD card (you get `/plugins/mangarr`),
and turn on **Settings → Connectivity → Plugins**. Then start File Transfer on
the reader, open its web page, go to **Plugins → Mangarr** and enter the
address (`http://<mangarr-host>:25600`), a reading-app device key and the
screen size, then **Save** and **Test**.

On the reader, **Home → Plugins → Mangarr** has *Continue reading*,
*Recently added* and *Library A to Z*. Each row is the chapter to read next in
its title, with where you are under it ("45 of 120 read · 3 new · Ongoing").
**Fetch** downloads it to `/Manga` as XTCH: pages pre-rendered for the screen
with white margins trimmed, levels fitted to e-ink and spreads turned
sideways, plus a cover page first that becomes the chapter's tile on Home.
Leaving the chapter or putting the reader to sleep sends progress back;
reaching the last page marks the chapter read. Titles that read as webtoons
(vertical or webtoon direction) are left out unless **Show webtoons** is on.

## 6. Accounts: reading together

Everyone who reads here gets an account, with their own progress, their own
devices and their own notifications. The library itself is shared.

1. **Settings → Users & groups → Invites → Create an invite**: pick the
   group, how many people may use it and when it expires. Send the link; they
   choose a username and password (or single sign-on, see §9) and are in. The
   invite is spent when it runs out of uses.
2. **Groups** carry the permissions and what part of the library their
   members see:

   | Permission | What it allows |
   |---|---|
   | Administrator | settings, modules, system, users |
   | Manage the library | add, edit and delete series, the queue, sources, history |
   | Handle requests | see, add and decline what people ask for |
   | Request series | ask for series to be added |
   | Reading apps | the Komga-compatible API and device keys |
   | Download files | the CBZ of a chapter |

   Reading the library they can see, their own progress and their own account
   need no permission. Built-in **Admins** and **Users** can't be deleted.
3. **What they see**: a group can be limited to series with certain tags,
   without others. Libraries are given to groups and users on the library
   itself (*Libraries* in §4). Series outside what they see don't exist
   for its members — not in the library, the web reader, the Komga API or the
   search.
4. **Their own progress**: progress belongs to the account. Progress from
   their apps, the web reader and their own Komga/Kavita account (§10) all
   land there, and deleting the account deletes it (My account → *Your data*
   exports it first). On a series page an
   administrator sees how far everyone got; others see only themselves.
5. **Sessions**: My account → *Security* lists where you're signed in, and signs other
   sessions out. Changing a password, disabling an account or *Sign out
   everywhere* ends its sessions at once.
6. **Login protection**: 10 failed attempts for the same name or address
   (30 from one address) lock signing in there for 15 minutes; it covers the
   web login, invite links and the Komga API.
7. **Language and mode**: My account → *Preferences* picks the UI language
   (English, Russian or Ukrainian; *Automatic* follows the browser). People who
   may change the library start in **reading mode**, which hides the editing
   controls; the switch at the bottom of the sidebar turns on **editing
   mode**.
8. **Your data**: My account → *Your data* → **Export my data** downloads a
   file with your own progress (down to the page), reading history and time,
   followed titles, and reader and interface settings; nothing of other users,
   no password and no library files. *From another mangarr* in the same place on the other
   server matches each title to that library (by source, then AniList/MAL id,
   then name) and shows the result first; titles it doesn't have are listed,
   and a match can be changed or skipped. Progress that is already further
   there is kept, and importing again adds nothing twice. To move a whole
   install, use a backup (§17).

## 7. Requests, following series and personal notifications

**Requests** (Jellyseerr-style) let people ask for series without giving them
the run of the library.

- Someone with *Request series* opens **Requests → Request a series**,
  searches the metadata providers and asks, with a note if they like. Asking
  for something someone already asked for joins their request.
- People with *Handle requests* (or *Manage the library*) see them under
  **Requests → To handle**: **Add series** opens the usual add flow with the
  metadata filled in and links the request, **Link** points it at a series
  that's already there under another name, **Decline** gives a reason.
- Many at once: filter the list by title, type, who asked and language, sort
  it, tick requests (or select all that match) and **Decline**, change their
  **Language** or **Delete** them together. Administrators also get **Find
  sources and add**: the requests become an import on the **Import** page,
  where sources are found by title first, then you pick the library,
  profile and what to monitor, check the matches (filter by who asked) and
  add them in one go. Each requester gets one message listing what was added
  instead of one per title. Deleting that import puts the requests back.
- A request becomes *Approved* when the series is in the library and
  *Available* when its first chapter is imported. Whoever asked follows the
  series and hears about each step.
- A group can have **Add members' requests without approval** turned on: when
  Quick search finds a confident source, the series is added straight away;
  otherwise the request waits for a person.
- The install's notification modules can send **New requests** (Settings →
  Notifications).

**Following**: the bell on a series page (and the *Following* filter in the
library). New chapters of series you follow go to your linked Telegram or
Discord account. Chapters a series already had when it was added aren't
announced to followers, so adding many titles at once doesn't send a
message for each.

**Personal notifications** come from the server's own Telegram and Discord
bots, as private messages. Nobody enters tokens or addresses but the admin.

1. The admin sets up the bots under **Settings → Notifications → Messenger
   bots** (or with `MANGARR_MESSENGER_*` variables, see
   [configuration](configuration.md)):
   - **Telegram**: create a bot with @BotFather and paste its token. **Test**
     checks it. mangarr long-polls the bot, so it needs no public address.
   - **Discord**: create an application in the Discord developer portal, add
     a bot to it, and paste the client id, client secret and bot token. Add
     the redirect URL the page shows (built from Settings → General → *Public
     URL*) under OAuth2 → Redirects. The bot can only message people who share
     a server with it, so invite it to your server.
   - **Allow instant messages** and the **daily digest** hour apply to
     everyone.
2. Everyone links their own account under **My account → Notifications**:
   **Link Telegram** opens a chat with the bot (press *Start*), **Link
   Discord** signs in with Discord. They choose what they hear about (new
   chapters of series they follow, their requests) and how often: off,
   instant, a daily digest, or both. Request news always goes out right away.
   `/stop` in Telegram unlinks.
3. Messages wait in a queue and are retried, so a restart or a hiccup at
   Telegram or Discord delays them instead of losing them. If someone blocks
   the bot, their link is paused and My account says how to fix it.

Each bot can also post install-wide events (new requests, health, failed
downloads, …) to a Telegram group or channel, or a Discord channel: set the
*Announcements* field on its card and pick the events. The other broadcast
targets (ntfy, Gotify, Apprise, webhooks) stay under **Broadcast targets**.

Notification targets people set up for themselves in earlier versions are
turned off; a Telegram one that used the server's bot becomes a linked
account. Settings → Notifications lists the rest so you can remove them.

## 8. Reading in the browser

mangarr has its own reader, so a browser is enough: open a chapter from the
chapters table, the **Continue reading** shelf or the button on a series
page (`/read/<chapter>`). Chapters that aren't downloaded are streamed from
the source and queued, as in the apps.

- **Modes**: right to left, left to right, vertical, and **webtoon** (one long
  strip, side padding, gaps on or off).
- **Pages**: fit screen, width, height or original size; two-page spreads
  (with the cover alone) or single pages; **split double pages** into two, in
  reading order.
- **Crop borders** removes the uniform white or black margins around a page,
  measured on the server, so pages keep their quality.
- **Tap zones** as in Mihon (L-shaped, Kindle-style, edges, left/right, off,
  and inverted), keyboard (arrows, space, Page Up/Down, Home/End, `f` for
  full screen, `m` for the bars, Esc to leave) and swipes.
- Progress is saved as you read and shared with everything else; the last page
  finishes the chapter and the next one follows, after a card that says what
  comes next.
- **Webtoons** scroll straight on into the next chapter, past a thin divider,
  and hold their place while pages above them load. *Load ahead* (2, 5 or 10
  screens) and how far a tap scrolls are settings, and **Auto scroll** (the
  *Auto* button, or `A`, with `+`/`-` for the speed) runs at a speed you pick.
  In a phone's browser the bars get out of the way of the strip.
- Settings are kept **per series on each device** (like Mihon), and *Use for
  all series* makes them that device's default. A device that has none yet
  starts from what the account had.

### Reading offline

The web app keeps working without the server: in a phone's browser, from the
home screen, or through a server restart.

- While you read, the open chapter and the next ones (*Save ahead on this
  device*: off, 1, 3 or 5) are saved in the browser, so reading carries on
  when the server is away.
- **Save on device** on a title page saves chosen chapters, or the next 5, 10
  or 15 unread (asking again saves the next ones). When the app opens, the
  next chapters of what you're reading are saved too.
- **On device** (in the menu once something is saved) shows the space used
  and what is still saving, and removes chapters, also the ones you've read.
- Chapters saved ahead stop at a storage limit, 2 GB unless you pick another
  under **On device**. Chapters you save yourself don't count towards it.
- What is saved belongs to the account that saved it. Someone else signing in
  on the same browser doesn't see it, and progress made offline waits for the
  account that made it.
- Offline, the library and title pages show what was last loaded and the
  chapters saved here. Progress and reading time are kept on the device and
  sent, dated when you read them, once the server answers.

Searching, adding titles, downloads and settings still need the server.

### Reading statuses and lists

Every account has a **status** per title (Reading, Planned, Completed, On hold,
Dropped), the built-in **Favorites** and lists of its own: the bookmark button
next to *Follow* on a title page sets them, the library's *List* filter shows
them, and My account → *Profile* renames or deletes them. They belong to
the title, so its language editions share them. Importing from a site account
or an app backup fills them in (§14).

### Discover and Updates

- **Discover** puts recommendations from your unread library (based on what
  you read and follow), recently updated series and popular titles from your
  catalogs on one page. Titles that aren't in the library can be added or
  requested from there.
- **Updates** lists new chapters and newly added series over the last 7, 30 or
  90 days, filterable by read state and whether a chapter is downloaded.

### What the reader asks the server for

Worth knowing when a page feels slow, or when you put a proxy in front:

- Pages are **streamed** from the archive with a length, an `ETag` and a
  `Last-Modified`, so a page you have already seen comes back as a 304 and
  costs nothing. Give the proxy nothing to do here: don't buffer, don't
  re-compress.
- A phone gets a **page its own size** (`?w=`), made once and kept in the
  cache; the full-size page is served to anything wide enough for it. Turn it
  off in Settings → Reading apps if you'd rather always serve originals.
- The blurred page you see for a moment is the thumbnail the library already
  had; the real page replaces it when it arrives.
- Every response carries `Server-Timing` and an `X-Request-Id`, so the
  browser's network panel says where a slow request went, and the same id is
  in the log.

### Soundtracks: music while reading (optional)

The reader can play sound that fits what you read: music from Spotify,
through each reader's own **Spotify Premium** account, or ambience and
sound effects from sound packs, which need no Spotify at all. Without
Spotify, skip the steps below and install the sound packs.

1. Create an app at [developer.spotify.com/dashboard](https://developer.spotify.com/dashboard)
   (the developer account needs Premium) and tick **Web API** and
   **Web Playback SDK**.
2. Open **Settings → Soundtracks → Spotify**, copy the **Redirect URI**
   into the Spotify app, and paste the app's **Client ID** back.
3. In the Spotify dashboard, add each listener's Spotify email under
   **User Management**. An app in development mode allows **5 people** at
   most, so this suits a household.

Spotify only signs people in over **HTTPS** (or `http://127.0.0.1`).
A plain-HTTP server needs a reverse proxy with a certificate first, and
**Settings → General → Public URL** set to its `https://` address; see
[reverse-proxy.md](reverse-proxy.md).

**Moods** are what plays: a Spotify playlist, album or track, and up to
four ambience loops and eight sound effect pads from sound packs, with a
colour and an icon. mangarr starts with eight (Calm, Melancholy, Tense,
Action, Horror, Romance, Comedy, Mystery) without music; the starter packs
give them ambience when installed. Admins pick music and sounds for them on
the **Moods** tab and can add more (for places and moments: "Storm at the
harbor"). On a title's page admins choose the mood
everyone hears (**Default**); each reader can pick their own (**My
version**), mute the title, or **Reset to default**.

Sound is off until a reader taps the speaker button in the reader's top
bar; the choice is remembered on that device. In the sound sheet each
reader picks **Spotify music** (the mood's playlist, its ambience quietly
under it) or **Ambience** (the mood's loops and effects alone); readers
without Spotify connected get Ambience. On a computer the browser tab
plays the music itself; on phones, where Spotify's web player doesn't run,
mangarr starts the music on the reader's Spotify app or speaker (pick it
under **Play music on…**). Spotify keeps playing each mood by its playlist
or album; mangarr never mixes into Spotify's audio, it only sets its
volume.

**Sound packs** add ambience loops and sound effects, which play in the
browser tab (also for readers without Spotify). **Settings → Soundtracks →
Spotify & packs** installs them from the catalog (by default the CC0
starter packs at
[github.com/Asion001/mangarr-sounds](https://github.com/Asion001/mangarr-sounds):
weather, city, nature, combat and everyday objects), from an uploaded zip,
or by scanning a folder on the server for packs downloaded elsewhere; a
pack's ready-made scenes arrive as moods. On a title's **Soundtrack** page,
and with **Start a mood here** in the reader, cues start a mood from a
chapter or a page; a reader's own cues win over the default ones. Soundtracks export to
a file and import on another server, by chapter number and sound hash.

**Automatic moods** (Sound packs settings, off by default): mangarr reads
chapter titles for each mood's keywords ("battle", "farewell", "secret"…;
edit them per mood) and places automatic cues, marked **Auto** with how
sure it is, where the mood changes. They fill in only where nobody placed a
cue: a reader's cue wins, then an admin's, then automatic page and chapter
cues, then the title's mood, then a mood suggested by its genres. Editing
an automatic cue makes it a normal one. It runs after new chapters arrive,
from **Find moods now** on a title's Soundtrack page, and for the whole
library from the settings.

**Moods from pages** (Sound packs settings, off by default) goes further:
an image model (CLIP ViT-B/32, 8-bit) compares every page with a few
English descriptions per mood ("a manga page of a tense standoff"; edit
them per mood under *How its pages look*), and where one mood leads for
about four pages, an automatic page cue starts it. Scores are kept per
file, so a chapter is scored once (again only when the descriptions
change). It runs as a low-priority job after new chapters arrive, ahead of
readers with music on (the chapter they open and the next two), and from
**Find moods in pages** on a title's Soundtrack page.

It needs ONNX Runtime, which the **full image** (amd64 and arm64) and the
**desktop worker zips** include; the slim image and the plain binaries
can't score pages and say so in the settings. The full image scores pages
itself; with the slim one (or to keep the work off the server), give a
worker the **Moods** role (§12). The model, about 150 MB, is downloaded
from Hugging Face and checked the first time it's needed, into
`<data>/models/moods` (a worker uses its data folder, or its user cache
folder). To use your own
ONNX Runtime 1.23 build, point `MANGARR_ONNXRUNTIME` at its library.

## 9. Single sign-on (optional)

Sign in with Authentik, Authelia, Keycloak, Pocket ID, Google or any other
OpenID Connect provider: **Settings → Single sign-on**.

1. Create an OAuth2/OpenID application at the provider with the **redirect
   URL** shown on the page (set Settings → General → *Public URL* first, so
   the address is right).
2. Fill in the issuer URL, client id and secret, turn it on and save. mangarr
   checks the issuer's discovery document when you save.
3. **Accounts**: *Make an account on first sign-in* lets anyone the provider
   lets through in; leave it off and people need an invite, which they can
   redeem with the provider's account. *Sign in to an account here with the
   same username* links existing accounts — only turn it on if you control
   usernames at the provider, since anyone who can pick one there could take
   over that account.
4. **Groups**: map the provider's groups to mangarr groups. People land in
   the first group that matches, at every sign-in, so the provider stays the
   source of truth. *Turn away people in none of these groups* keeps everyone
   else out. The last administrator never loses the role this way.
5. **Passwords**: turn *Keep password sign-in for everyone* off to make
   single sign-on the only way in. Administrators may still use a password,
   so you can get back in when the provider is down.
## 10. Progress sync and cleanup (optional)

Cleanup deletes chapters **every counted user** has finished.

1. Each person links *their own* Komga or Kavita account under **My account → Apps & servers** (Komga only exposes progress to the user itself).
2. Settings → Users & groups: **Counts for cleanup** picks whose progress cleanup waits
   for (administrators count by default).
3. Cleanup → enable, keep **Dry run** on at first, check the preview.
4. Defaults: ongoing series only, keep the last read chapter (keeps Mihon's
   tracker anchored), 7-day grace period, people who never opened a series
   don't block it, `keep` tag excludes a series, files go to the recycle bin.
5. Cleaned chapters are never downloaded again; use **Restore** on a chapter
   to get it back.

Read progress arrives **live from Komga**: each linked account keeps Komga's
event stream open, so a chapter read on any device shows up in mangarr within
seconds (My account → Apps & servers shows *live*). Kavita is checked on a
timer (every 30 minutes by default). Each series shows how far its readers
got (*Continue: ch. N*, a read bar on the Series page, and a link
to open it in Komga).

## 11. Processing: upscaling and re-encoding (optional)

Processing is configured per profile (Settings → Profiles). By default it runs
**in the background**: chapters are imported as downloaded (readable right
away) and processed later, rewritten at the same path so Komga keeps read
progress. Background work runs behind downloads (System → Workers → *Chapter
files processed at once*, one by default); use Settings → Schedule to pause it
outside the night. When you turn processing on
for a profile, mangarr asks whether to process chapters you already have.

### Upscaling

Small pages look soft on an iPad. Profiles can upscale pages narrower than a
threshold (default 1400 px) with waifu2x / Real-CUGAN / Real-ESRGAN.

1. Give it a GPU. The full image (`:latest`, amd64) contains the upscalers:
   - **On the server itself** (e.g. an Intel or AMD iGPU): pass `/dev/dri` and the
     render group (`group_add`, see the compose example). mangarr then turns
     on the *Upscale* role of **This server** automatically (when a real GPU
     is visible).
   - **On another machine** (a desktop GPU): run it as a worker with the
     upscale role (§12). NVIDIA needs the container toolkit.

   System → Workers lists this server and every worker in one table. Work
   goes to the lowest priority number that is online and has room, so you
   choose whether the server's GPU or a worker goes first (this server starts
   after the workers); chapters wait while none is available. Each row can
   also pick its own **Upscale model** instead of the profile's, for a
   machine that is better at, or only fast enough for, another model. The
   scale is adjusted to one that model has, and the chapter records the
   model that was really used.
2. Pick a model: `realesr-animevideov3` is fastest (good for colour
   webtoons), `waifu2x-cunet` cleans black & white manga well and keeps its
   screentone dots, `realcugan` is sharper but can blur fine screentone into
   flat gray. `opencomic-balanced` has the cleanest lines and keeps
   screentone, in black & white and in color, and is slower; `opencomic-fast`
   is its faster version, offered as a test. Both need a GPU. A profile can use
   one model for black & white pages and another for color ones (each page is
   checked for color): new profiles start with `opencomic-balanced` for both
   when a GPU that has it is online, otherwise with `waifu2x-cunet` for black &
   white and `realesr-animevideov3` for color.
   System → Compare models runs several models on the same pages of a chapter
   or a recycled file, on the machine you choose, and shows any two side by
   side with the time each took. It works with workers alone too. A
   comparison is an entry of the processing queue with high priority (see
   below), also across a restart, so you can leave and open its results later
   from any device. They run one at a time, and the last 10 are kept, in
   `comparisons` in the data folder.
3. Settings → Profiles → enable upscaling, choose model and widths. If the
   upscaler is offline, chapters wait and are upscaled when it's back.

### High priority

Any entry of the download or processing queue can be given **High priority**
in Activity. It goes before everything else, and while it is processed the
other processing on the same machine pauses: each chapter finishes the batch
of pages it is on, keeps what is done, and goes on from there afterwards. A
pause isn't a failed try. Downloads that are already running don't stop.

Comparisons of upscale models have it by default. So does the download of a
chapter someone is reading before it is downloaded: it goes ahead of the other
high priority entries, and loses it a few minutes after the last page was
turned. Workers pause once they run this version; an older worker finishes
what it has first.

### Tall webtoon pages

Profiles can split webtoon strips into shorter segments. Splitting goes by
shape, not pixels: only pages more than 3× as tall as they are wide are split
(manga pages are about 1.4×, so upscaled pages are never cut), into segments at
most 2× as tall as wide, about one phone screen. Both ratios can be changed in
the profile. The step runs after upscaling and before re-encoding, prefers a
full-width light or dark gap near each balanced cut, and falls back to a hard
cut when there is no safe gap. Segments keep the page's full width.

When re-encoding follows, segments use lossless PNG as the hand-off. Otherwise
JPEG, PNG, WebP, BMP and AVIF keep their source format. Animated images and
JPEG XL are left untouched. The CBZ is renumbered in reading order, ComicInfo's
page count is updated, and saved per-user progress moves to the corresponding
segment. The profile's existing-chapters prompt and reprocess action apply the
same split to files already in the library.

### Re-encoding (AVIF / JPEG XL)

| Format | Saves | Readers that can't open it |
|---|---|---|
| AVIF (lossy) | typically 40–70% | Chunky only through Komga's OPDS (Komga converts); 32-bit ARM Komga. KOReader reads it through mangarr's `/opds`, which converts to JPEG |
| JPEG XL (lossless, JPEG pages only) | ~20%, reversible | Kavita. KOReader reads it through mangarr's `/opds`, which converts to JPEG |
| JPEG XL (lossy, quality 1–100) | depends on quality; more than lossless | Same as lossless JPEG XL |

Mihon 0.17+, Tachimanga, Panels (iOS 17+) and Komga's official amd64/arm64
image read both. After the first re-encoded chapter mangarr asks Komga whether
it could read it; if not, re-encoding pauses with a health error until you
resume it (System → Status).

- Encoders: the full image and the desktop worker zips include `avifenc`,
  `cwebp` and (except macOS and Windows) `cjxl`, which use every core. The slim
  image uses a built-in AVIF encoder that works everywhere but is much slower.
- AVIF pages are written progressive (layered) whenever the encoder can: the
  full image's `avifenc` 1.4+ does, the slim built-in encoder writes plain AVIF.
  Chrome shows a low-detail page first and sharpens it as it downloads; other
  readers (Apple's decoder on iOS, libavif in Mihon) show the full-quality page
  as usual. It costs about 6% in size and 20% in encoding time.
- Page size rules (Profile → Page processing → Page size) apply to every
  page: images under the junk size (300 px on the longest side by default:
  spacers, logos, tracking pixels) are never upscaled or re-encoded and can be
  removed from the chapter, and pages wider than the limit are shrunk (a
  two-page spread may be twice as wide). A chapter made only of junk is
  blocklisted on that source and the next source is tried.
- Low-resolution releases (Profile → Releases): when most pages are narrower
  than the set width, mangarr can try another source first and keep the
  release only when no other source has the chapter, or reject it outright.
- Pages are kept as they are unless re-encoding saves at least the configured
  percentage; black-and-white pages are encoded without color.
- Try settings on your own pages: Profile → *Preview on a chapter* (shows the
  pages side by side and gives a sample CBZ to open on the iPad), or
  ```bash
  docker exec mangarr mangarr bench encode "/data/manga/en/Series/Series Ch.0001.cbz"
  ```
- Originals go to the recycle bin unless you turn that off (to free the space
  immediately).

## 12. Workers: other machines

A worker is the same image started with `MANGARR_MODE=worker`, the address of
this server and a key of its own. It asks the server for work and uploads what
it produced, so it needs **no port and no inbound access** — a worker behind
someone else's NAT works exactly like one in the same rack.

1. System → Workers → **Add worker**. Give it a name, tick what it may do, and
   copy the key: only its hash is kept here, so that is the one time it can be
   read.
2. Run it:
   ```yaml
   mangarr-worker:
     image: ghcr.io/asion001/mangarr:latest
     environment:
       MANGARR_MODE: worker
       MANGARR_SERVER_URL: http://mangarr:8787
       MANGARR_WORKER_KEY: mgw_…          # from System → Workers
     devices:
       - /dev/dri:/dev/dri                # only for upscaling
     restart: unless-stopped
   ```
   It appears online in System → Workers within a few seconds, with its build,
   its platform and (for upscaling) the models and devices it found.
   To use multiple GPUs in parallel, set `MANGARR_UPSCALER_GPU=0,1` on the
   worker (or set the built-in upscaler's **GPU** setting to `0,1`). Each
   listed index gets one concurrent batch slot. `auto` keeps one default
   device slot. The worker stats API reports the GPU index used by its batches.
   List only GPUs that are up to it: a processor's integrated graphics beside a
   real card is slower and often can't run the larger models. A batch that
   fails or comes out black on one listed GPU is done again on the others, and
   the GPU that failed gets no batches of that model for an hour.

The roles:

| Role | What it does | Why |
|---|---|---|
| Download | Fetches a chapter's pages and uploads them here | The requests come from the worker's address, so a second machine spreads the load a site sees — and a slow uplink at home isn't the bottleneck |
| Upscale | Runs the upscaler on batches of pages | The GPU box does the work; the server keeps the library |
| Encode | Processes downloaded pages: resizes, upscales (with its own engine), splits and re-encodes them | All image work off the server, when it runs with `MANGARR_PROCESSING=workers` (below) |
| Moods | Scores pages against soundtrack moods (§8, *Moods from pages*) | The image model's CPU time off the server; needs ONNX Runtime, which the worker zips and the full image have |

Notes:

- **Who downloads what.** With Settings → Downloads → *worker placement* on
  `auto` (the default), a chapter goes to a worker when one with the download
  role is online and is downloaded here otherwise; `workers` waits for one and
  `local` never uses them. The server still resolves the page addresses —
  that needs the source module's session — and still paces each catalog, so a
  worker cannot hammer a site harder than the throttling allows.
- **Pages are checked on arrival** and written into the same staging folder a
  local download uses, so importing, processing and history are identical
  either way.
- **A worker that dies mid-chapter** loses its task after a lease (two
  minutes) and another worker — or this server — picks it up. After three
  tries the chapter is failed as an infrastructure error and retried later,
  never blocklisted.
- **Priority and limits.** Each worker has a priority (lower first): a
  lower-priority worker gets a kind of task only when every better-placed
  online worker that can take it is full, so a GPU box can go first and a
  spare machine only catches the overflow. System → Workers → *Worker
  concurrency* caps tasks per worker (overridable per worker) and across all
  of them. Each row also sets *Pages at a time*, how many pages one of its
  downloads fetches at once (0 leaves it to the worker's
  `MANGARR_WORKER_PAGE_CONCURRENCY`, 4 by default; a catalog's own
  politeness limit still caps it). A running worker picks up both on its
  next request for work, so no restart is needed.
  The *This server* row takes the same two limits for the work it does
  itself: *Concurrent tasks* caps the downloads and chapter files it works
  on at once (0 leaves only the other limits), and *Pages at a time* is
  Settings → Downloads' page concurrency.
- **Switching one off** in System → Workers stops it being given work at
  once; removing it invalidates its key.
- **Shared storage.** A worker in the same compose file as the server can
  mount the server's data folder at the same path (`/config`) and set
  `MANGARR_WORKER_SHARED_STORAGE=true`. It then reads and writes the pages of
  its upscale and processing tasks in place instead of sending them over
  HTTP. A task whose files it can't see falls back to HTTP, so a wrong mount
  is slower, not broken. Run it as the same user as the server.
- `MANGARR_MODE=upscaler` still starts a worker (it says so), but the old
  push-based node with its own port and the server's admin key is gone.

### A worker on a desktop (Windows, macOS, Linux)

A gaming PC makes a good upscaler, and it doesn't need Docker. Each release
has a `mangarr-worker` zip for Windows (x64), macOS (Apple silicon) and
Linux (x64): the program, with the waifu2x / Real-CUGAN / Real-ESRGAN
/ OpenComic upscalers in an `upscalers` folder and the native encoders (`avifenc`,
`cwebp`, and `cjxl` on Linux) in an `encoders` folder next to it (Windows's
`avifenc` needs the Visual C++ runtime; without it the worker falls back to
the slower built-in encoder). The upscalers use the computer's own GPU
driver through Vulkan, so NVIDIA, AMD and Intel cards all work (Linux needs
the Vulkan loader, `libvulkan1`, installed). Every build of `main` leaves the same zips on its CI run, under Artifacts.

1. System → Workers → **Add worker** and copy the key.
2. Unzip anywhere and start `mangarr-worker` (`mangarr-worker.exe` on
   Windows). It opens its status page, http://127.0.0.1:8790, in the
   browser.
3. Enter the server's address and the key, tick the roles, and save. The
   page then shows what the worker is doing (each task with its progress),
   totals since it started, the last tasks and its log. **Stop** hands back
   what it holds; closing the window or Ctrl+C stops it too.

**Settings** (top right) changes them later. With several graphics cards,
tick each under *GPUs*: each runs its own batch, so set *Tasks at once* (or
the worker's row in System → Workers) to at least the number of cards. While
the worker is switched on in System → Workers it keeps the computer from
going to sleep (the screen may still turn off); switched off there, or
stopped on the page, the computer sleeps as usual, and the worker picks up
again when it is switched back on. *Keep this computer awake* turns that
off.

Settings are kept in the user's config folder (`%AppData%\mangarr-worker`
on Windows) and can still be set as environment variables, which win and
show as locked on the page. `-listen` (or `MANGARR_WORKER_UI_LISTEN`) moves
the page, `-no-browser` doesn't open it, and `-headless` runs from the
environment alone without a page. The page only answers on this computer.

On macOS, a downloaded zip is quarantined: run
`xattr -dr com.apple.quarantine` on the unzipped folder once, or the
upscalers won't start.

### Keeping workers up to date

A worker says which build it runs when it connects (its version, CI run
number and commit), and System → Workers marks one on an earlier build with
*Update to …*. While System → Workers → *Update workers with this server* is
on (the default), the server also tells the worker on every request for
work. Builds compare by CI run number, so a worker follows the server to
whatever it runs, a release or a build of `main`, but never to an earlier
build; a server or worker built locally (no run number) is left alone. A
worker on another build keeps getting work until it updates.

**Desktop workers** update themselves. The worker stops taking new tasks,
finishes the ones it holds, downloads the zip of the server's build for its
platform, checks it against the `.sha256` published next to it, runs the new
program once to check it starts and reports the expected build, and only
then puts it and the zip's `encoders` folder in place of the old ones (kept
next to them as `mangarr-worker.old` and `encoders.old`) and restarts. The
`upscalers` folder is left as it is, except that the OpenComic models are
added when it has none. The status page shows *Updating*
meanwhile and reconnects on its own. If the new build starts three times
without reaching the server, the old program and encoders are put back and
that build is not tried again on that machine (`mangarr-worker.skip` next to
the program; delete it to try again). A failed download or check leaves
everything as it was; the worker carries on and tries again a quarter of an
hour later. The program's folder has to be writable by the user running it.
Untick *Update automatically when the server is updated* in its settings (or
set `MANGARR_WORKER_AUTO_UPDATE=false`) to update it by hand instead.

Where the zips come from is stamped into the server when it is built:
`UPDATE_URL`, a template with `{version}`, `{build}`, `{commit}` and `{zip}`
(the zip's file name), and `IMAGE`, the image name without a tag (`make`,
`docker build --build-arg`, `scripts/worker-zip.sh`). This repository's CI
publishes every push's zips and checksums on a prerelease of its own,
`build-<run number>`, keeps the newest 30, and stamps the matching URL in,
so the machine needs to reach github.com. A fork's CI stamps its own; a build
without `UPDATE_URL` still marks outdated workers but can't update them.

**Workers in a container** never replace themselves (they have no access
to Docker, and shouldn't): the worker only logs that the server is newer,
and keeps working. Update its image the way you update the server's, for
example from cron on the machine that runs it:

```sh
docker compose pull mangarr-worker && docker compose up -d mangarr-worker
```

or with an image-update tool that recreates containers when their tag moves.
Keep the worker on the same tag as the server (`latest`, or the same pinned
version) so both move together.

### Processing in a separate container

Upscaling and re-encoding are the heaviest things mangarr does, and in the
default setup (`MANGARR_MODE=integrated`, `MANGARR_PROCESSING=local`) they
run inside the server: a GPU driver crash or a huge page that runs the
container out of memory takes the web UI down with it. To keep the server
light, move all of it into a worker next to it:

1. System → Workers → **Add worker**, with the **Encode** role (and
   **Upscale** when profiles upscale: the worker upscales with its own engine,
   so it needs `/dev/dri` instead of the server).
2. Start the server with `MANGARR_MODE=server` (no built-in upscaler, even one
   set up earlier) and `MANGARR_PROCESSING=workers` (the processing stage is
   handed to a worker instead of running here).
3. Add the worker to the same compose file, sharing the data folder:
   ```yaml
   mangarr-worker:
     image: ghcr.io/asion001/mangarr:latest
     user: "1000:1000"                    # the same user as the server
     environment:
       MANGARR_MODE: worker
       MANGARR_SERVER_URL: http://mangarr:8787
       MANGARR_WORKER_KEY: ${MANGARR_WORKER_KEY}
       MANGARR_WORKER_ROLES: encode,upscale
       MANGARR_WORKER_SHARED_STORAGE: "true"
     volumes:
       - ./mangarr:/config                # the server's data folder, same path
     devices:
       - /dev/dri:/dev/dri                # only for upscaling
     mem_limit: 4g                        # a crash here restarts the worker only
     restart: unless-stopped
   ```

Instead of `MANGARR_PROCESSING=workers` you can switch the **This server**
row off in System → Workers (the same as *Concurrent tasks* `-1`). That keeps
all work off the server without a restart: downloads wait for a worker with
the download role, and processing goes to one with the encode role. Only
sources whose pages can't be fetched by a worker then stop downloading.

While no such worker is online, new chapters are imported unprocessed (the
health page says why) and processed once it is back; reprocessing jobs wait
and retry. Previews on the profile page still run on the server.

## 13. Moving and renaming

- **Move a series** to another library or folder name: Edit on the series
  page, or select several on the Series page (*Select* → *Move…*). Files move
  in the background (copied, verified and then deleted when the destination is
  on another disk); downloads for that series wait meanwhile. Turn off *Move
  the files* when you already moved them by hand.
- **Move a whole library**: Settings → Media management → Edit on a library,
  then change its path or storage with *Move the files* on. Update library server path mappings afterwards.
- **Rename files** after changing the naming format: series page → *Rename
  files* (or several at once from the Series page), with a preview. Folders can
  follow title changes (Media management → *Rename a series folder when its
  title changes*).
- **Read progress**: moving files to another Komga/Kavita library (or renaming
  them) can reset progress there. mangarr keeps each reader's progress and
  writes it back once the server has scanned the new files (readers need linked
  accounts, see section 10). It never lowers progress on the server.

### Storages: disks and S3-compatible buckets

Every library is kept on a **storage**: a folder on this server (for
example an HDD at `/mnt/hdd` and an SSD at `/mnt/ssd`) or an S3-compatible
bucket. Settings → Media lists them; one is the **primary**, where new
libraries go unless you pick another. A library's path is relative to its
storage: `manga/en` on the storage `hdd` is `/mnt/hdd/manga/en`, and in a
bucket it is the key prefix `manga/en`. The database, caches and download
staging stay in the data folder; the recycle bin follows the primary
storage. Pages are read from a bucket with ranged requests, so opening a
page doesn't fetch the whole chapter. Changing a library's storage
moves it there (its series are copied, checked, then removed
from the old one).

**storage.json.** Storages, the primary and libraries (`rootFolders`) can be declared in
`<data folder>/storage.json` (`/config/storage.json` in Docker), or a file
`MANGARR_STORAGE_FILE` points at, e.g. a Kubernetes ConfigMap. It is applied
at every start; what it declares shows locked in the UI. `${VAR}` is
replaced by that variable, so secrets can stay in the environment:

```json
{
  "primary": "bucket",
  "storages": [
    { "name": "hdd", "type": "local", "path": "/mnt/hdd" },
    { "name": "bucket", "type": "s3", "endpoint": "https://s3.example.com",
      "region": "auto", "bucket": "manga", "prefix": "mangarr",
      "accessKeyId": "…", "secretAccessKey": "${S3_SECRET}",
      "publicEndpoint": "", "pathStyle": true }
  ],
  "rootFolders": [
    { "storage": "hdd", "path": "manga", "name": "Manga", "language": "*" },
    { "storage": "bucket", "path": "webtoons", "name": "Webtoons", "language": "ko,ja" }
  ]
}
```

`language` is `*` for any language with a subfolder per language, or the
codes the library takes (`"en"`, `"ko,ja"`); `languages` and
`languageFolders` say the same in full. Leaving them out takes any
language. Who sees a library is set in the UI.
`MANGARR_ROOT_FOLDERS` takes a storage too: `hdd:manga|*`. With
`MANGARR_STORAGE_LOCKED=true` storages, the primary and which storage a
library is on can only be set this way; the UI and API show them read-only.

The older `MANGARR_STORAGE=s3` and `MANGARR_S3_*` variables still work for
one upgrade: at start the bucket they name is saved as a storage ("Primary
bucket"), made the primary, and given the libraries that relied on it;
the variables can then be removed.

To move an existing library into a bucket:

1. Add the bucket as a storage (or point the old variables at it), then run
   the migration where the files are, with the `MANGARR_STORAGE=s3` and
   `MANGARR_S3_*` variables for that bucket and the server's database
   (`MANGARR_DB` or its data folder), e.g. inside the running container:
   `docker exec -e MANGARR_STORAGE=s3 -e MANGARR_S3_… mangarr mangarr storage migrate`
   (`/mangarr storage migrate` in the slim image).
   `--dry-run` lists what it would copy; `--from /data/manga=/mnt/manga`
   reads a root folder from another place on this machine. It copies every
   root folder and the recycle bin (`--skip-recycle` leaves the bin behind),
   skips files already there with the same size, never deletes anything, and
   ends by checking that every chapter file the database knows is in the
   bucket. Keys are the whole paths, as the "Primary bucket" import expects.
2. Stop mangarr, run the migration again (it only copies what changed since),
   then start it with those variables once: the bucket becomes the primary
   storage holding those root folders. Keep the old files until you're
   happy; mangarr doesn't touch them. A single root folder can also be moved
   to a bucket from Settings → Media with Change location, while mangarr runs.

With the library in a bucket:

- **Whole-chapter downloads** (a reading app's offline download, the web
  reader's *Download*) are sent straight to the bucket with a signed link
  that works for 15 minutes, so they don't pass through the server. Reading
  devices must reach the bucket: set the storage's public endpoint when they
  reach it at another address than the server does, or turn off *Send
  downloads straight from the S3 bucket* (Settings → Reading apps) to keep
  downloads going through the server. The same switch lets the **web reader** read pages straight
  from the bucket: it fetches each page as a byte range of the chapter's
  archive, so pages don't pass through the server either. The bucket has
  to let the site read it (CORS): the server adds that rule itself for
  its own address (Settings → General → Public URL) when it starts and
  when a reader first asks; for other addresses run
  `mangarr storage cors --origin https://manga.example.com` (with the same
  `MANGARR_S3_*` variables; it replaces the bucket's rules). Until then,
  and for small placeholder copies, JPEG XL pages (not every
  browser shows them) and accounts that may not download, pages come
  through the server, which resizes, converts and caches them.
- **Workers that download** build the chapter's archive themselves and
  upload it straight to the bucket with a signed link, so the pages never
  pass through the server. The server still decides everything (which pages
  to keep, the ComicInfo, the file name) and moves the upload into place
  with a copy inside the bucket. A worker with the encode role also does the
  chapter's processing then; pages that need upscaling, or a worker without
  the encode role, send the pages to the server as before. Uploads that
  never got moved into place are deleted from `<root folder>/.mangarr-staging`
  after a day. Workers must reach the bucket at the address in
  the storage's public endpoint (or its endpoint).
- Other worker tasks fetch and upload over HTTP. Turn off
  `MANGARR_WORKER_SHARED_STORAGE` on workers that used to share the server's
  folders.
- **Komga or Kavita reading the same folders** need a file system; point them
  at the bucket through a mount (rclone, s3fs) or use mangarr's own
  Komga-compatible API and OPDS feed instead.
- Free space checks and cleanup's free-space goal skip the bucket (it has no
  disk to fill), and backups still cover the data folder only, not the
  library.

## 14. Importing from Mihon, Tachiyomi, Suwayomi or Aidoku

Import library → upload a backup:

- **Mihon, Tachiyomi and forks (J2K, SY, …), Suwayomi**: `.tachibk` or
  `.proto.gz` (Mihon: More → Backup and restore → Create backup; Suwayomi:
  Settings → Backup). Old Tachiyomi JSON backups aren't supported: restore
  them in Mihon and make a new backup.
- **Aidoku**: `.aib` (Settings → Backups).

Nothing is added until you start the import. mangarr first matches every
manga in the background:

- **Source**: Mihon/Suwayomi source ids are the same as Keiyoushi's, so a
  manga maps exactly to its catalog. When the catalog's extension isn't
  installed, *Install extensions* installs the missing ones and matches those
  manga again. Aidoku sources are matched by name; MangaDex links are converted
  directly, others are checked at the catalog or found by title. Anything
  unsure is marked *Needs review* with the best suggestion: *Accept* it or
  *Pick source* (the usual search).
- **Metadata**: AniList from the backup's tracker (MAL ids are converted
  through AniList), otherwise a confident title match. You can pick or remove
  it per manga.
- **Already in the library**: the source is added to the existing series and
  read chapters are merged. Manga that appear twice (the same series at two
  sources) become one series with both sources.

Options (per import): library and profile (overridable per category),
categories as tags, only library manga (not history), and **monitoring from
the first unread chapter**, so read chapters aren't downloaded again. Read
chapters are imported for a reader (a new "Mihon backup" reader by default;
pick your own to let cleanup use them). With *Mark them read in
Komga/Kavita*, chapters you read that get downloaded later are marked read on
your library server too. Scanlators you excluded in the app stay blocked for
that series (Edit series → *Blocked scanlators*).

Importing fetches each series' chapter list from its source, with the usual
request throttling, so a library of hundreds of series takes a while; the page
shows progress and can be left. Running an import again only picks up
entries that aren't imported yet (and retries failed ones).

### From another Mangarr server

Import library → **From another Mangarr server** brings over a whole library:
titles with their sources, libraries, tags and monitoring, everyone's reading
progress, and the chapter files.

- **Connect**: enter the other server's address and its API key (Settings →
  General there). Both servers need a version with this import. The key gives
  full access to the other server, so prefer `https` outside your own network;
  it is never shown again and is deleted once the chapters are copied.
- **A file**, when the servers can't reach each other: System → Backups on the
  other server, either a backup or a smaller *library file* (*Save library
  file*). It holds no chapters, so those are downloaded from the sources.

In the review, pick a library here for each library there and who gets each
reader's progress (readers with the same name are matched already), and choose
what happens to the chapters: *Copy the files*, *Download again* or *Titles
only*. When files are copied, titles whose sources aren't installed here can
be imported too. Titles you already have only get what is missing, and reading
progress that is further along here is kept.

Titles are added first; the files are then copied in the background, each
checked against its checksum. You can pause that, and it goes on after a
restart or when the other server is back. A file that can't be copied after
three tries is downloaded from the title's sources instead. If the other
server is gone for good, delete the import: the chapters still waiting can
then be downloaded like any other. Nothing is changed on the other server.

### From a manga site account

Import library → **From a site account** reads your lists and progress from a
site's account instead of a backup. Sites that support it (the built-in
*mangarr sources* module must be enabled):

- **Senkuro**: paste the account's sign-in token (below).
- **MangaLib**: paste your profile's address. MangaLib shows lists to anyone,
  so no sign-in is needed; lists you made private aren't read. The site keeps
  the chapter reached by its id, so the number is looked up from the title's
  chapter list while matching.

The site only signs you in on its own pages, so paste the account's sign-in
token: sign in at senkuro.me in a computer browser, open the developer tools
(F12) → Application (Storage in Firefox) → Cookies, and copy `access_token`.
mangarr uses it once to read the account and doesn't keep it.

The result opens in the same review. Every title links to the site's catalog
directly; the account's lists (Reading, Planned, Completed, Favourites, On
hold, Dropped and your own) work like backup categories, and Dropped starts
skipped. The site keeps only the chapter you reached in each title, so every
chapter numbered below it is marked read, and the page you stopped on is kept
for that chapter. A chapter left open at its last page counts as read once its
page count is known (when it's downloaded).

### Users bringing their own library

Every signed-in user can do the same for themselves under **My account → Your
data → Bring your library here**, from an app backup or a site account. The review
shows which titles are on this server: those get the user's progress (and a
follow) at once, never lowering progress that's further along. Titles that
aren't here can be ticked to **ask for them**: together they go to the
admins as one import on the **Import** page, named after the user, with
their lists and progress, and one request under **Requests → To handle**
stands for it (**Review in Import**). The import is reviewed like an admin's
own: filter it by list, pick the titles and import them. The read state goes
to the user who asked, along with a follow and their lists, and they hear
how many of their titles were added. Declining the request deletes the
import.

## 15. PostgreSQL (optional)

mangarr starts on SQLite. To move to PostgreSQL (13 or newer), create an
empty database and a user for mangarr, then open **System → Database**:
enter the server's details, **Test connection**, then **Move data and
switch**. mangarr pauses downloads and tasks, copies everything (usually
seconds), and restarts on PostgreSQL. The address is kept in
`/config/database.dsn`. The SQLite file stays in `/config`; **Move to SQLite**
on the same page copies the data back.

If you set `MANGARR_DB` yourself, the page still copies the data, and then
tells you to change the variable and restart the container.

## 16. Logs, caches and bug reports

- **Logs** are written to `/config/logs/mangarr.txt` (rotated at 5 MB, 5 files
  kept; `MANGARR_LOG_DIR=off` disables them). System → Logs downloads them as a
  zip. API keys, passwords, tokens and module secrets are masked in the page,
  in copies and in downloads.
- **Performance numbers** (System → Performance) are saved every 5 minutes
  and on shutdown to `/config/logs/performance.json.gz`, so the last day and
  week survive restarts and updates. Once an hour the log also gets a
  `performance` line: requests, p50/p95, queries and the route that took the
  most time.
- **Download diagnostics** (System → Status) bundles logs, status, health,
  modules, settings and the queue for a bug report, masked the same way.
  Series titles and folder names are included, so look through it before
  posting it publicly.
- **Image cache**: thumbnails and covers are stored as 768px JPEGs (sources
  often send multi-megapixel originals, which also upset iOS Safari). The
  cache stays under Settings → General → *image cache limit* (512 MB by
  default) by removing the oldest images; System → Status shows its size and
  can *Compact* or clear it.

## 17. Backups & upgrades

Daily backups go to `/config/backups` (System → Backups). They hold the
whole database as a SQLite file on both SQLite and PostgreSQL installs, so a
backup restores into either, also on another install: **Add a backup file**,
then **Restore** (mangarr replaces its data and restarts; your library files
aren't touched). Suwayomi's own data is disposable: mangarr keeps the
real identity of every series (`sourceId` + URL) and re-links if Suwayomi's
database is lost. When upgrading Suwayomi, mangarr shows a health warning if
the version differs from the tested one.

### Upgrading mangarr

1. **Take a backup** (System → Backups → **Back up now**) and keep a copy of
   it outside `/config`.
2. **Pull the new image.** Pin a version tag (`ghcr.io/asion001/mangarr:1.2.0`)
   to choose when you upgrade; `latest` follows every release and `main`
   every commit (see the image tags in the README). Then
   `docker compose pull mangarr && docker compose up -d mangarr`.
3. **Migrations run on start.** The new version upgrades the database by
   itself, on SQLite and PostgreSQL alike, before it serves anything. Open
   tabs show *mangarr was updated*; press **Update** to load the new web app.
   Workers follow the server's version on their own (§12, "Keeping workers
   up to date").

**From a development build.** 1.0 creates its database from one baseline
that holds every change made before it. A database that 0.9.0 or a later
`main` build opened upgrades as usual. An older one, or a backup it made,
has to be opened by 0.9.0 first: start `ghcr.io/asion001/mangarr:0.9.0`
once, then the new version. mangarr says so on start if it finds one.

**Rolling back.** A database that a newer version has migrated isn't meant
for an older one. Go back by starting the old image and restoring the backup
from step 1 (System → Backups → **Add a backup file**, then **Restore**).
Library files are never part of an upgrade or a restore.

**Suwayomi** is pinned to the version mangarr is tested with (see
`docker/compose.example.yml`). Upgrade it together with mangarr when the
compose example changes; mangarr shows a health warning when the running
version differs.
