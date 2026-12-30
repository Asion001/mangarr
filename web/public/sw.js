// Mangarr's service worker: opens the app without the server, shows what
// was last loaded (library, title pages, covers), answers the reader from
// chapters saved on this device (src/lib/offline), and queues reading
// progress until the server is back, so a server restart or a dropped
// network doesn't stop reading.
//
// Kept as plain JavaScript in public/ so it is served as is next to
// index.html; the tests load this file and call its functions directly.

const SHELL = "mangarr-shell-v1";
/** The last answer to each API request, shown while the server is away. */
const REMEMBERED = "mangarr-api-v1";
/** Progress and reading time sent while the server was away, oldest first. */
const OUTBOX = "mangarr-outbox-v1";
/** How long a request may take before a remembered answer is shown instead. */
const PATIENCE = 4000;
/** Answers bigger than this (file downloads) aren't remembered. */
const REMEMBER_MAX = 5e6;
/** A saved chapter's cache, followed by the account it was saved for and its id; src/lib/offline/store.ts writes it (chapterCacheName there). */
const CHAPTER_PREFIX = "mangarr-chapter-";
/** Remembers whose answers are kept here, for the next time this worker starts. */
const OWNER = "mangarr-owner-v1";
const OWNER_KEY = "./__owner";
/** The width a saved page was stored at, on the cached response. */
const WIDTH_HEADER = "x-mangarr-width";
/** Ambience and effects already played, so a soundtrack carries on offline; a sound's file never changes (its ETag is its hash). */
const SOUNDS = "mangarr-sounds-v1";
/** Series covers, shown from here at once and checked with the server behind them. */
const COVERS = "mangarr-covers-v1";

/**
 * The account signed in on this browser ("user:3"), "" when signed out, or
 * undefined before any answer said. Everything kept from the server belongs
 * to it: saved chapters and unsent progress are kept per account, and the
 * rest is dropped when another account signs in.
 */
let ownerNow;
let ownerRead = null;
async function owner() {
  ownerRead ??= (async () => {
    if (!(await caches.has(OWNER))) return;
    const r = await (await caches.open(OWNER)).match(OWNER_KEY);
    const kept = r && (await r.text());
    if (ownerNow === undefined) ownerNow = kept;
  })().catch(() => undefined);
  await ownerRead;
  return ownerNow;
}

/** ownerOf names the account in a sign-in status. Must match accountKey in src/api/persist.ts. */
const ownerOf = (status) => (status.authenticated ? `${status.account?.kind ?? "guest"}:${status.account?.id ?? 0}` : "");

/** Sign-in questions are numbered as they are asked, so an answer that comes in after a newer one is ignored. */
let asked = 0;
let settled = 0;
let settling = Promise.resolve();

/** setOwner notes who is signed in, as the server answered question number `turn`; one change at a time. */
function setOwner(next, turn) {
  return (settling = settling.catch(() => undefined).then(async () => {
    if (turn < settled) return;
    settled = turn;
    if ((await owner()) !== next) await changeOwner(next);
  }));
}

/** changeOwner drops what was kept for the account before. */
async function changeOwner(next) {
  ownerNow = next;
  sources.clear();
  checkedCovers.clear();
  queued = true; // progress this account left behind earlier can go now
  await Promise.all([REMEMBERED, COVERS, SOUNDS].map((name) => caches.delete(name)));
  await (await caches.open(OWNER)).put(OWNER_KEY, new Response(next));
  // every open tab, also one that signed in as someone else earlier
  if (typeof self !== "undefined" && self.clients) (await self.clients.matchAll({ includeUncontrolled: true })).forEach((c) => c.postMessage({ type: "mangarr:owner", owner: next }));
}

/** askOwner asks the server who is signed in, for a page that asked before this worker answered for it. */
async function askOwner(scope) {
  const turn = ++asked;
  const r = await fetch(new URL("api/v1/auth/status", scope).href, { credentials: "same-origin", cache: "no-store" });
  const status = r.ok ? await r.json() : null;
  if (status && typeof status.authenticated === "boolean") await setOwner(ownerOf(status), turn);
  return owner();
}

/** route sorts a request path (below the app's base) into what answers it. */
function route(path) {
  let m = path.match(/^api\/v1\/read\/chapters\/(\d+)\/pages\/(\d+)$/);
  if (m) return { kind: "page", chapter: m[1], n: Number(m[2]) };
  m = path.match(/^api\/v1\/read\/chapters\/(\d+)(\/bounds|\/pages\/\d+\/bounds)?$/);
  if (m) return { kind: m[2] ? "bounds" : "chapter", chapter: m[1] };
  if (/^api\/v1\/read\/chapters\/\d+\/(progress|time)$/.test(path)) return { kind: "outbox" };
  if (/^api\/v1\/audio\/tracks\/\d+\/stream$/.test(path)) return { kind: "sound" };
  if (/^api\/v1\/series\/\d+\/cover$/.test(path)) return { kind: "cover" };
  // live events, signed page links and chapter files go straight to the server
  if (path === "api/v1/events" || path.startsWith("api/v1/img/p/") || /\/file$/.test(path)) return { kind: "network" };
  if (path.startsWith("api/")) return { kind: "remember" };
  if (path.startsWith("assets/")) return { kind: "asset" };
  return { kind: "shell" };
}

/** fits: a saved page stored at width `have` can stand in for a request at `want` (0: the full scan). */
function fits(have, want) {
  if (!want) return false;
  return have === 0 || have >= want;
}

async function chapterCache(id) {
  const who = await owner();
  if (!who) return null;
  const name = `${CHAPTER_PREFIX}${who}/${id}`;
  return (await caches.has(name)) ? caches.open(name) : null;
}

/** answered is a response the server actually gave (a restarting server's proxy answers 502). */
const answered = (r) => r && r.status < 500;

/** Marks an answer this worker made itself, so the pages don't take it for the server being back (src/lib/connection.ts). Must match OFFLINE_HEADER there. */
const OFFLINE_HEADER = "x-mangarr-offline";
function mine(r) {
  const headers = new Headers(r.headers);
  headers.set(OFFLINE_HEADER, "1");
  return new Response(r.body, { status: r.status, statusText: r.statusText, headers });
}

/** Whether the server answered last time; the pages show an offline pill while it doesn't (src/lib/offline/connection.ts). */
let reachable = true;
function heard(ok) {
  if (ok && queued) void flush();
  if (ok === reachable || typeof self === "undefined" || !self.clients) return;
  reachable = ok;
  void self.clients.matchAll().then((list) => list.forEach((c) => c.postMessage({ type: "mangarr:reachable", reachable: ok })));
}

async function networkOr(request, fallback) {
  try {
    const r = await fetch(request);
    heard(answered(r));
    if (answered(r)) return r;
    const f = await fallback();
    return f ? mine(f) : r;
  } catch (err) {
    heard(false);
    const r = await fallback();
    if (r) return mine(r);
    throw err;
  }
}

async function page(request, chapter, n, scope) {
  const cache = await chapterCache(chapter);
  const saved = cache && (await cache.match(request, { ignoreSearch: true }));
  const want = Number(new URL(request.url).searchParams.get("w") || 0);
  if (saved && fits(Number(saved.headers.get(WIDTH_HEADER) || 0), want)) return mine(saved);
  const direct = await fromBucket(chapter, n, want, scope);
  if (direct) return direct;
  return networkOr(request, async () => saved);
}

/**
 * Reading straight from the bucket: with the library in an S3 bucket that
 * lets this site read it, the server hands out a signed link to a
 * chapter's archive and where each page's bytes are in it
 * (api/v1/read/chapters/{id}/source), and pages are fetched from there as
 * byte ranges instead of through the server. Anything that doesn't work
 * goes back to the server for that chapter.
 */
const sources = new Map();
/** How long a chapter the server can't hand out stays with the server. */
const SOURCE_RETRY = 10 * 60e3;
/** Placeholders (small blurred copies) stay with the server: the full page would waste their point. */
const DIRECT_MIN_WIDTH = 400;

function chapterSource(chapter, scope) {
  const now = Date.now();
  const have = sources.get(chapter);
  if (have && (have.pending || have.until > now)) return have.promise;
  const entry = { pending: true, until: 0, promise: null };
  entry.promise = (async () => {
    try {
      const origin = new URL(scope).origin;
      const r = await fetch(new URL(`api/v1/read/chapters/${chapter}/source?origin=${encodeURIComponent(origin)}`, scope).href, { credentials: "same-origin" });
      if (!r.ok) {
        entry.until = Date.now() + SOURCE_RETRY;
        return null;
      }
      const v = await r.json();
      // a minute early, so no page is asked for with a link about to run out
      entry.until = Date.parse(v.expiresAt) - 60e3;
      return { url: v.url, pages: new Map((v.pages || []).map((p) => [p.number, p])) };
    } catch {
      entry.until = Date.now() + SOURCE_RETRY;
      return null;
    } finally {
      entry.pending = false;
    }
  })();
  sources.set(chapter, entry);
  return entry.promise;
}

/** fromBucket fetches page n of a chapter straight from the bucket, or answers undefined to leave it to the server. */
async function fromBucket(chapter, n, want, scope) {
  if (!n || (want && want <= DIRECT_MIN_WIDTH)) return undefined;
  const src = await chapterSource(chapter, scope);
  const p = src && src.pages.get(n);
  if (!p) return undefined;
  try {
    const r = await fetch(src.url, { headers: { Range: `bytes=${p.offset}-${p.offset + p.size - 1}` }, mode: "cors", credentials: "omit" });
    // 200 would be the whole archive: the bucket ignored the range
    if (r.status !== 206) throw new Error(`the bucket answered ${r.status}`);
    const body = await r.arrayBuffer();
    if (body.byteLength !== p.size) throw new Error("a short page");
    return new Response(body, { headers: { "Content-Type": p.mediaType, "Cache-Control": "private, max-age=86400" } });
  } catch {
    // this chapter goes back to the server for a while
    sources.set(chapter, { pending: false, until: Date.now() + SOURCE_RETRY, promise: Promise.resolve(null) });
    return undefined;
  }
}

async function chapterData(request, chapter, cacheFirst) {
  const cache = await chapterCache(chapter);
  const saved = cache && (await cache.match(request, { ignoreSearch: true }));
  if (saved && cacheFirst) return mine(saved);
  return networkOr(request, async () => saved && withQueuedProgress(saved, chapter));
}

/** withQueuedProgress puts the progress still waiting in the outbox into a saved chapter's details, so it opens where you stopped. */
async function withQueuedProgress(saved, chapter) {
  let page = 0;
  const who = (await owner()) ?? "";
  for (const item of await outboxItems()) {
    if (item.owner === who && item.url.endsWith(`/read/chapters/${chapter}/progress`)) page = JSON.parse(item.body || "{}").page || page;
  }
  if (!page) return saved;
  const ch = await saved.json();
  if (page > (ch.progress?.page || 0)) ch.progress = { ...ch.progress, page, completed: page >= (ch.pages?.length || Infinity) };
  return new Response(JSON.stringify(ch), { headers: { "Content-Type": "application/json" } });
}

/** keep: an answer worth remembering (not a download). */
function keep(r) {
  if (r.status !== 200) return false;
  const type = r.headers.get("content-type") || "";
  if (!type.includes("json") && !type.startsWith("image/") && !type.includes("text/html")) return false;
  return Number(r.headers.get("content-length") || 0) <= REMEMBER_MAX;
}

/**
 * fresh asks the server and keeps a good answer in the cache called `name`,
 * falling back to the kept one while the server is away or slow. `first`
 * sees the server's answer before it is handed on, and says whether to keep it.
 */
async function fresh(request, name, { key = request, first } = {}) {
  const who = await owner();
  const hit = caches.open(name).then((cache) => cache.match(key));
  const net = fetch(request).then(
    async (r) => {
      const current = first ? await first(r.clone()) : name === SHELL || who === (await owner());
      heard(answered(r));
      // an answer that comes in after someone else signed in isn't theirs
      if (keep(r) && current) {
        const copy = r.clone();
        void caches.open(name).then((cache) => cache.put(key, copy)).catch(() => undefined);
      }
      return r;
    },
    (err) => {
      heard(false);
      throw err;
    },
  );
  const slow = new Promise((resolve) => setTimeout(resolve, PATIENCE, "slow"));
  try {
    const r = await Promise.race([net, hit.then((h) => (h ? slow : net))]);
    if (r !== "slow" && answered(r)) return r;
    const h = await hit;
    return h ? mine(h) : r;
  } catch (err) {
    const h = await hit;
    if (h) return mine(h);
    throw err;
  }
}

async function remember(request) {
  if (!new URL(request.url).pathname.endsWith("/auth/status")) return fresh(request, REMEMBERED);
  // who is signed in: known before the page gets the answer, so nothing it
  // asks for next can come from another account's copies
  const turn = ++asked;
  return fresh(request, REMEMBERED, {
    first: async (r) => {
      if (r.status !== 200) return false;
      const status = await r.json().catch(() => null);
      if (!status || typeof status.authenticated !== "boolean") return false;
      await setOwner(ownerOf(status), turn);
      return ownerOf(status) === (await owner());
    },
  });
}

let queued = true; // checked once at start: an earlier run may have left some
let flushing = null;

async function outboxItems() {
  if (!(await caches.has(OUTBOX))) return [];
  const cache = await caches.open(OUTBOX);
  const keys = await cache.keys();
  const items = [];
  for (const k of keys) {
    const r = await cache.match(k);
    items.push({ key: k, owner: r.headers.get("x-owner"), url: r.headers.get("x-url"), method: r.headers.get("x-method"), type: r.headers.get("content-type"), body: await r.text() });
  }
  return items.sort((a, b) => (a.key.url < b.key.url ? -1 : 1));
}

/** flush sends what the outbox holds for the account signed in, oldest first; it stops at the first that can't go yet. Another account's stays until they sign in again. */
function flush() {
  flushing ??= (async () => {
    const cache = await caches.open(OUTBOX);
    const who = (await owner()) ?? "";
    for (const item of await outboxItems()) {
      // kept by a version that didn't note whose it was. That one sent what it
      // could as soon as the server answered, so what is left waited for a
      // sign-in and may be anyone's: it isn't sent as this account's
      if (item.owner === null) {
        await cache.delete(item.key);
        continue;
      }
      if (item.owner !== who) continue;
      if (((await owner()) ?? "") !== who) return;
      let r;
      try {
        r = await fetch(new Request(item.url, { method: item.method, body: item.body, headers: { "Content-Type": item.type || "application/json" }, credentials: "same-origin" }));
      } catch {
        return;
      }
      // not signed in yet, or still restarting: wait for the next chance
      if (r.status === 401 || !answered(r)) return;
      await cache.delete(item.key);
    }
    queued = false;
  })().finally(() => (flushing = null));
  return flushing;
}

/** dated adds when it happened to progress or reading time kept for later, so the server dates it then and not when it arrives. */
function dated(body) {
  try {
    const v = JSON.parse(body);
    if (v && typeof v === "object" && !Array.isArray(v) && !v.at) return JSON.stringify({ ...v, at: new Date().toISOString() });
  } catch {
    // not JSON: sent as it came
  }
  return body;
}

let seq = 0;
/** outbox sends progress or reading time, or keeps it to send later when the server doesn't answer. */
async function outbox(request) {
  const body = await request.clone().text();
  const who = (await owner()) ?? "";
  try {
    const r = await fetch(request);
    heard(answered(r));
    if (answered(r)) return r;
  } catch {
    heard(false);
  }
  const cache = await caches.open(OUTBOX);
  const key = `${new URL(request.url).origin}/__outbox/${String(Date.now()).padStart(15, "0")}-${String(seq++).padStart(6, "0")}`;
  await cache.put(key, new Response(dated(body), { headers: { "x-url": request.url, "x-method": request.method, "x-owner": who, "content-type": request.headers.get("content-type") || "application/json" } }));
  queued = true;
  return new Response(JSON.stringify({ queued: true }), { status: 202, headers: { "Content-Type": "application/json", [OFFLINE_HEADER]: "1" } });
}

/** sound answers a sound pack's file from the copy kept the first time it played. */
async function sound(request) {
  // a part of a file (Range) can't be told apart from the whole in the cache
  if (request.headers.has("range")) return fetch(request);
  const who = await owner();
  const cache = await caches.open(SOUNDS);
  const hit = await cache.match(request);
  if (hit) return hit;
  const r = await fetch(request);
  heard(answered(r));
  if (r.status === 200 && who === (await owner())) void cache.put(request, r.clone()).catch(() => undefined);
  return r;
}

/** Covers already checked with the server since this worker started. */
const checkedCovers = new Set();

/**
 * cover answers a series cover from the copy kept last time, at once, and
 * asks the server behind it (once per cover while this worker runs) so a
 * changed picture shows next time. Waiting on the server for every cover of
 * the library, as other API answers do, made a reloaded library fill in one
 * cover at a time. The link carries the series' version, so a new cover
 * usually comes under a new link; a cover's older versions are dropped.
 */
async function cover(request) {
  // the full-size file (?size=full) is a different picture under the same path
  if (new URL(request.url).searchParams.has("size")) return remember(request);
  const who = await owner();
  const cache = await caches.open(COVERS);
  const hit = await cache.match(request);
  const ask = async () => {
    const r = await fetch(request);
    heard(answered(r));
    if (keep(r) && who === (await owner())) {
      const copy = r.clone();
      void (async () => {
        await cache.delete(request, { ignoreSearch: true });
        await cache.put(request, copy);
      })().catch(() => undefined);
    }
    return r;
  };
  if (hit) {
    if (!checkedCovers.has(request.url)) {
      checkedCovers.add(request.url);
      void ask().catch(() => heard(false));
    }
    return hit;
  }
  try {
    const r = await ask();
    if (answered(r)) return r;
    const old = await cache.match(request, { ignoreSearch: true });
    return old ? mine(old) : r;
  } catch (err) {
    heard(false);
    // another version of the same cover beats none while the server is away
    const old = await cache.match(request, { ignoreSearch: true });
    if (old) return mine(old);
    throw err;
  }
}

async function shell(request) {
  // every page of the app is index.html; the router takes it from there
  return fresh(request, SHELL, { key: "./index.html" });
}

async function asset(request) {
  const cache = await caches.open(SHELL);
  const hit = await cache.match(request);
  if (hit) return hit;
  const r = await fetch(request);
  if (r.ok) void cache.put(request, r.clone());
  return r;
}

/** handle answers one fetch, or returns undefined to leave it to the browser. */
function handle(request, scope) {
  if (!request.url.startsWith(scope)) return undefined;
  const path = new URL(request.url).pathname.slice(new URL(scope).pathname.length);
  const r = route(path);
  if (r.kind === "outbox" && request.method !== "GET") return outbox(request);
  if (request.method !== "GET") return undefined;
  // the pages asking whether the server is back (src/lib/offline/connection.ts): only the server may answer
  if (new URL(request.url).searchParams.has("ping")) return networkOr(request, async () => undefined);
  if (r.kind === "page") return page(request, r.chapter, r.n, scope);
  if (r.kind === "bounds") return chapterData(request, r.chapter, true);
  if (r.kind === "chapter") return chapterData(request, r.chapter, false);
  if (r.kind === "asset") return asset(request);
  if (r.kind === "sound") return sound(request);
  if (r.kind === "cover") return cover(request);
  if (r.kind === "remember") return remember(request);
  if (r.kind === "shell" && request.mode === "navigate") return shell(request);
  return undefined;
}

if (typeof self !== "undefined" && typeof self.registration !== "undefined") {
  self.addEventListener("install", (event) => {
    // the app's own files, so it opens offline (the build lists them, vite.config.ts)
    event.waitUntil(
      (async () => {
        const cache = await caches.open(SHELL);
        const list = await fetch("offline-manifest.json").then((r) => (r.ok ? r.json() : [])).catch(() => []);
        await cache.addAll(["./index.html", ...list]).catch(() => undefined);
        await self.skipWaiting();
      })(),
    );
  });
  self.addEventListener("activate", (event) => {
    event.waitUntil(
      (async () => {
        // an older build's files are of no use once this one runs
        const cache = await caches.open(SHELL);
        const list = new Set(await fetch("offline-manifest.json").then((r) => (r.ok ? r.json() : null)).catch(() => null));
        if (list.size) {
          for (const req of await cache.keys()) {
            const path = new URL(req.url).pathname.slice(new URL(self.registration.scope).pathname.length);
            if (path.startsWith("assets/") && !list.has(path)) await cache.delete(req);
          }
        }
        await self.clients.claim();
        void flush();
      })(),
    );
  });
  // a page only says that it's there: who is signed in is the server's to say
  self.addEventListener("message", (event) => {
    if (event.data?.type === "mangarr:ask-owner") {
      // answered also when nothing changed: the page waits for it
      const reply = (who) => who !== undefined && event.source?.postMessage({ type: "mangarr:owner", owner: who });
      event.waitUntil(askOwner(self.registration.scope).then(reply, () => undefined));
    }
  });
  self.addEventListener("fetch", (event) => {
    const r = handle(event.request, self.registration.scope);
    if (r) event.respondWith(r);
  });
}
