import { describe, expect, test } from "vitest";
import src from "../../../public/sw.js?raw";

const scope = "https://m.example/base/";
type Entry = Map<string, Response>;

/** load runs public/sw.js against fake caches and a fake network. */
function load(network: (req: Request) => Promise<Response>, stored: Record<string, Entry> = {}) {
  // signed in as user 1, unless the test says otherwise
  stored["mangarr-owner-v1"] ??= new Map([[`${scope}__owner`, new Response("user:1")]]);
  const caches = {
    has: async (name: string) => name in stored,
    delete: async (name: string) => delete stored[name],
    open: async (name: string) => {
      stored[name] ??= new Map();
      const entry = stored[name];
      const key = (r: Request | string, ignoreSearch?: boolean) => {
        const u = new URL(typeof r === "string" ? new URL(r, scope).href : r.url);
        if (ignoreSearch) u.search = "";
        return u.href;
      };
      return {
        match: async (r: Request | string, o?: { ignoreSearch?: boolean }) => {
          const want = key(r, o?.ignoreSearch);
          for (const [k, v] of entry) if ((o?.ignoreSearch ? key(k, true) : k) === want) return v.clone();
          return undefined;
        },
        put: async (r: Request | string, v: Response) => void entry.set(key(r), v),
        delete: async (r: Request | string) => entry.delete(typeof r === "string" ? key(r) : r.url),
        keys: async () => [...entry.keys()].map((k) => new Request(k)),
      };
    },
  };
  return new Function("caches", "fetch", "self", `${src}; return { route, fits, handle, flush };`)(caches, network, undefined) as {
    route: (p: string) => { kind: string; chapter?: string };
    flush: () => Promise<void>;
    fits: (have: number, want: number) => boolean;
    handle: (r: Request, scope: string) => Promise<Response> | undefined;
  };
}

const down = async () => {
  throw new TypeError("Failed to fetch");
};
const saved = (body: string, width?: number) =>
  new Response(body, { headers: width === undefined ? {} : { "x-mangarr-width": String(width) } });

describe("service worker", () => {
  test("sorts requests", () => {
    const { route } = load(down);
    expect(route("api/v1/read/chapters/7/pages/3")).toEqual({ kind: "page", chapter: "7", n: 3 });
    expect(route("api/v1/read/chapters/7")).toEqual({ kind: "chapter", chapter: "7" });
    expect(route("api/v1/read/chapters/7/bounds")).toEqual({ kind: "bounds", chapter: "7" });
    expect(route("api/v1/read/chapters/7/pages/3/bounds")).toEqual({ kind: "bounds", chapter: "7" });
    expect(route("api/v1/series").kind).toBe("remember");
    expect(route("api/v1/series/12/cover").kind).toBe("cover");
    expect(route("api/v1/events").kind).toBe("network");
    expect(route("api/v1/read/chapters/7/file").kind).toBe("network");
    expect(route("api/v1/read/chapters/7/progress").kind).toBe("outbox");
    expect(route("assets/index-abc.js").kind).toBe("asset");
    expect(route("read/7").kind).toBe("shell");
  });

  test("a saved page stands in for any width up to the one saved", () => {
    const { fits } = load(down);
    expect(fits(1080, 720)).toBe(true);
    expect(fits(1080, 1080)).toBe(true);
    expect(fits(1080, 1440)).toBe(false);
    expect(fits(1080, 0)).toBe(false);
  });

  test("answers a saved page without asking the server", async () => {
    let asked = 0;
    const { handle } = load(async () => (asked++, new Response("net")), {
      "mangarr-chapter-user:1/7": new Map([[`${scope}api/v1/read/chapters/7/pages/3`, saved("page", 1080)]]),
    });
    const r = await handle(new Request(`${scope}api/v1/read/chapters/7/pages/3?w=720`), scope)!;
    expect(await r.text()).toBe("page");
    expect(asked).toBe(0);
  });

  test("falls back to a smaller saved page when the server is down", async () => {
    const { handle } = load(down, {
      "mangarr-chapter-user:1/7": new Map([[`${scope}api/v1/read/chapters/7/pages/3`, saved("small", 720)]]),
    });
    const r = await handle(new Request(`${scope}api/v1/read/chapters/7/pages/3?w=1440`), scope)!;
    expect(await r.text()).toBe("small");
  });

  test("chapter details come from the server first, the saved copy while it restarts", async () => {
    const stored = { "mangarr-chapter-user:1/7": new Map([[`${scope}api/v1/read/chapters/7`, saved('{"id":7}')]]) };
    const up = load(async () => new Response('{"id":7,"fresh":true}'), stored);
    expect(await (await up.handle(new Request(`${scope}api/v1/read/chapters/7`), scope)!).text()).toContain("fresh");
    const restarting = load(async () => new Response("Bad Gateway", { status: 502 }), stored);
    expect(await (await restarting.handle(new Request(`${scope}api/v1/read/chapters/7`), scope)!).text()).toBe('{"id":7}');
  });

  test("an unsaved page goes to the server and fails as before", async () => {
    const { handle } = load(down);
    await expect(handle(new Request(`${scope}api/v1/read/chapters/8/pages/1`), scope)!).rejects.toThrow();
  });

  test("leaves other requests alone", () => {
    const { handle } = load(down);
    expect(handle(new Request(`${scope}api/v1/series`, { method: "POST" }), scope)).toBeUndefined();
    expect(handle(new Request("https://cdn.example/x.png"), scope)).toBeUndefined();
  });

  test("shows the last answer while the server is away", async () => {
    const stored: Record<string, Entry> = {};
    const up = load(async () => new Response('[{"id":1}]', { headers: { "content-type": "application/json" } }), stored);
    await (await up.handle(new Request(`${scope}api/v1/series`), scope)!).text();
    await new Promise((r) => setTimeout(r));
    const restarting = load(down, stored);
    const kept = await restarting.handle(new Request(`${scope}api/v1/series`), scope)!;
    // marked as the worker's own, so the pages don't take it for the server being back
    expect(kept.headers.get("x-mangarr-offline")).toBe("1");
    expect(await kept.text()).toBe('[{"id":1}]');
    await expect(restarting.handle(new Request(`${scope}api/v1/series/9`), scope)!).rejects.toThrow();
    // asking whether the server is back never gets a remembered answer
    await (await up.handle(new Request(`${scope}api/v1/auth/status?ping=1`), scope)!).text();
    await expect(restarting.handle(new Request(`${scope}api/v1/auth/status?ping=1`), scope)!).rejects.toThrow();
  });

  test("keeps progress while the server is away and sends it later", async () => {
    const stored: Record<string, Entry> = {
      "mangarr-chapter-user:1/7": new Map([[`${scope}api/v1/read/chapters/7`, saved('{"id":7,"pages":[1,2,3,4],"progress":{"page":1}}')]]),
    };
    const offline = load(down, stored);
    const put = (page: number) => new Request(`${scope}api/v1/read/chapters/7/progress`, { method: "PUT", body: JSON.stringify({ page }), headers: { "Content-Type": "application/json" } });
    const queued = await offline.handle(put(2), scope)!;
    expect(queued.status).toBe(202);
    expect(queued.headers.get("x-mangarr-offline")).toBe("1");
    expect((await offline.handle(put(3), scope)!).status).toBe(202);
    const ch = await (await offline.handle(new Request(`${scope}api/v1/read/chapters/7`), scope)!).json();
    expect(ch.progress.page).toBe(3);

    const sent: string[] = [];
    const back = load(async (req) => (sent.push(await req.text()), new Response("{}")), stored);
    await back.flush();
    // each goes dated when it happened, for the reading history
    const bodies = sent.map((b) => JSON.parse(b) as { page: number; at: string });
    expect(bodies.map((b) => b.page)).toEqual([2, 3]);
    for (const b of bodies) expect(Math.abs(Date.parse(b.at) - Date.now())).toBeLessThan(60_000);
    expect(stored["mangarr-outbox-v1"].size).toBe(0);
  });

  test("another account gets nothing kept for the one before", async () => {
    const stored: Record<string, Entry> = {
      "mangarr-chapter-user:1/7": new Map([
        [`${scope}api/v1/read/chapters/7`, saved('{"id":7,"pages":[1,2],"progress":{"page":1}}')],
        [`${scope}api/v1/read/chapters/7/pages/1`, saved("first's page", 0)],
      ]),
    };
    let user = 1; // 0: signed out
    let up = true;
    const sent: number[] = [];
    const net = async (req: Request | string) => {
      if (!up) throw new TypeError("Failed to fetch");
      const r = typeof req === "string" ? new Request(req) : req;
      if (r.url.endsWith("/auth/status")) return Response.json(user ? { authenticated: true, account: { kind: "user", id: user } } : { authenticated: false });
      if (!user) return new Response("", { status: 401 });
      if (r.method === "PUT") return sent.push(user), new Response("{}");
      if (r.url.includes("/chapters/7")) return new Response("refused", { status: user === 1 ? 200 : 403 });
      return Response.json([`library of ${user}`]);
    };
    const { handle, flush } = load(net, stored);
    const get = (path: string) => handle(new Request(scope + path), scope)!;
    const settle = () => new Promise((r) => setTimeout(r));
    const signIn = async (id: number) => {
      user = id;
      await get("api/v1/auth/status");
      await settle();
    };

    await signIn(1);
    await get("api/v1/series");
    await settle();
    expect(await (await get("api/v1/read/chapters/7/pages/1?w=720")).text()).toBe("first's page");
    up = false;
    await handle(new Request(`${scope}api/v1/read/chapters/7/progress`, { method: "PUT", body: '{"page":2}' }), scope);
    up = true;

    // straight to the second account, with no sign-out seen in between
    await signIn(2);
    expect((await get("api/v1/read/chapters/7/pages/1?w=720")).status).toBe(403);
    await flush();
    expect(sent).toEqual([]);
    up = false;
    await expect(get("api/v1/series")).rejects.toThrow();
    await expect(get("api/v1/read/chapters/7")).rejects.toThrow();
    up = true;

    // signed out, nothing opens either
    await signIn(0);
    expect((await get("api/v1/read/chapters/7/pages/1?w=720")).status).toBe(401);

    // the first account finds its chapter again, and its progress goes out as its own
    await signIn(1);
    expect(await (await get("api/v1/read/chapters/7/pages/1?w=720")).text()).toBe("first's page");
    await flush();
    expect(sent).toEqual([1]);
  });

  test("progress kept without saying whose it was isn't sent as this account's", async () => {
    const stored: Record<string, Entry> = {
      "mangarr-outbox-v1": new Map([[`${scope}__outbox/1`, new Response('{"page":2}', { headers: { "x-url": `${scope}api/v1/read/chapters/7/progress`, "x-method": "PUT" } })]]),
    };
    let asked = 0;
    const { flush } = load(async () => (asked++, new Response("{}")), stored);
    await flush();
    expect(asked).toBe(0);
    expect(stored["mangarr-outbox-v1"].size).toBe(0);
  });

  test("a late answer about who is signed in doesn't undo a newer one", async () => {
    const stored: Record<string, Entry> = {};
    const answers: ((id: number) => void)[] = [];
    const { handle } = load(() => new Promise((r) => answers.push((id) => r(Response.json({ authenticated: true, account: { kind: "user", id } })))), stored);
    const ask = () => handle(new Request(`${scope}api/v1/auth/status`), scope)!;
    const [older, newer] = [ask(), ask()];
    await new Promise((r) => setTimeout(r));
    answers[1](2);
    await newer;
    answers[0](1);
    await older;
    expect(await stored["mangarr-owner-v1"].get(`${scope}__owner`)!.clone().text()).toBe("user:2");
    await new Promise((r) => setTimeout(r));
    expect((await stored["mangarr-api-v1"].get(`${scope}api/v1/auth/status`)!.clone().json()).account.id).toBe(2);
  });

  test("an answer that arrives after someone else signed in isn't kept", async () => {
    const stored: Record<string, Entry> = {};
    let release = () => {};
    const { handle } = load(async (req) => {
      if (req.url.endsWith("/auth/status")) return Response.json({ authenticated: true, account: { kind: "user", id: 2 } });
      await new Promise<void>((r) => (release = r));
      return Response.json(["first's library"]);
    }, stored);
    const late = handle(new Request(`${scope}api/v1/series`), scope)!;
    await new Promise((r) => setTimeout(r));
    await handle(new Request(`${scope}api/v1/auth/status`), scope);
    release();
    await late;
    await new Promise((r) => setTimeout(r));
    expect([...(stored["mangarr-api-v1"]?.keys() ?? [])]).toEqual([`${scope}api/v1/auth/status`]);
  });

  test("shows a kept cover at once and checks it with the server behind it", async () => {
    const stored: Record<string, Entry> = {};
    const url = (v: number) => `${scope}api/v1/series/3/cover?v=${v}`;
    let asked = 0;
    let picture = "first";
    const up = load(async () => (asked++, new Response(picture, { headers: { "Content-Type": "image/jpeg" } })), stored);
    expect(await (await up.handle(new Request(url(1)), scope)!).text()).toBe("first");
    await new Promise((r) => setTimeout(r));
    expect(stored["mangarr-covers-v1"].size).toBe(1);

    // the next load answers from the kept copy without waiting on the server
    let release = () => {};
    const slow = load(() => new Promise((r) => (release = () => (asked++, r(new Response("second", { headers: { "Content-Type": "image/jpeg" } }))))), stored);
    picture = "second";
    expect(await (await slow.handle(new Request(url(1)), scope)!).text()).toBe("first");
    release();
    await new Promise((r) => setTimeout(r));
    // the server's newer picture is kept for next time, and asked for once only
    expect(await (await slow.handle(new Request(url(1)), scope)!).text()).toBe("second");
    expect(asked).toBe(2);

    // with the server away, an older version of the cover beats none
    const offline = load(down, stored);
    const old = await offline.handle(new Request(url(2)), scope)!;
    expect(await old.text()).toBe("second");
    expect(old.headers.get("x-mangarr-offline")).toBe("1");
  });

  test("keeps a sound once it played, so ambience plays on offline", async () => {
    const stored: Record<string, Entry> = {};
    const url = `${scope}api/v1/audio/tracks/4/stream`;
    let asked = 0;
    const up = load(async () => (asked++, new Response("rain", { headers: { "Content-Type": "audio/ogg" } })), stored);
    expect(await (await up.handle(new Request(url), scope)!).text()).toBe("rain");
    const offline = load(down, stored);
    expect(await (await offline.handle(new Request(url), scope)!).text()).toBe("rain");
    // a part of a file goes to the server as before
    await expect(offline.handle(new Request(url, { headers: { Range: "bytes=0-1" } }), scope)!).rejects.toThrow();
    expect(asked).toBe(1);
  });

  describe("reading straight from the bucket", () => {
    const sourceOf = (pages: { number: number; offset: number; size: number; mediaType: string }[]) =>
      new Response(JSON.stringify({ url: "https://bucket.example/lib/ch.cbz?X-Amz-Signature=abc", expiresAt: new Date(Date.now() + 3600e3).toISOString(), pages }), {
        headers: { "Content-Type": "application/json" },
      });
    const archive = "0123456789abcdefghij";

    function bucketNet(opts: { source?: Response | null; bucket?: (req: Request) => Response } = {}) {
      const asked: string[] = [];
      const net = async (input: Request | string, init?: RequestInit) => {
        const req = typeof input === "string" ? new Request(input, init) : input;
        asked.push(req.url);
        if (req.url.includes("/source?")) return opts.source === null ? new Response("", { status: 404 }) : (opts.source ?? sourceOf([{ number: 3, offset: 10, size: 4, mediaType: "image/webp" }]));
        if (req.url.startsWith("https://bucket.example/")) {
          if (opts.bucket) return opts.bucket(req);
          const [, a, b] = /bytes=(\d+)-(\d+)/.exec(req.headers.get("range") || "")!;
          return new Response(archive.slice(Number(a), Number(b) + 1), { status: 206 });
        }
        return new Response("from-server");
      };
      return { net, asked };
    }

    test("fetches a page as a byte range of the chapter's archive", async () => {
      const { net, asked } = bucketNet();
      const { handle } = load(net as (req: Request) => Promise<Response>);
      const r = await handle(new Request(`${scope}api/v1/read/chapters/7/pages/3?w=1080`), scope)!;
      expect(await r.text()).toBe("abcd");
      expect(r.headers.get("content-type")).toBe("image/webp");
      expect(asked.some((u) => u.includes("/pages/3"))).toBe(false);
      expect(asked.find((u) => u.includes("/source?"))).toContain(`origin=${encodeURIComponent("https://m.example")}`);
      // the source is asked for once per chapter
      await handle(new Request(`${scope}api/v1/read/chapters/7/pages/3`), scope);
      expect(asked.filter((u) => u.includes("/source?")).length).toBe(1);
    });

    test("leaves placeholders and pages it has no range for to the server", async () => {
      const { net } = bucketNet();
      const { handle } = load(net as (req: Request) => Promise<Response>);
      expect(await (await handle(new Request(`${scope}api/v1/read/chapters/7/pages/3?w=320`), scope)!).text()).toBe("from-server");
      expect(await (await handle(new Request(`${scope}api/v1/read/chapters/7/pages/4`), scope)!).text()).toBe("from-server");
    });

    test("goes to the server when the server can't hand the chapter out", async () => {
      const { net, asked } = bucketNet({ source: null });
      const { handle } = load(net as (req: Request) => Promise<Response>);
      expect(await (await handle(new Request(`${scope}api/v1/read/chapters/7/pages/3`), scope)!).text()).toBe("from-server");
      expect(asked.some((u) => u.startsWith("https://bucket.example/"))).toBe(false);
    });

    test("a bucket that fails sends the chapter back to the server", async () => {
      const { net, asked } = bucketNet({ bucket: () => new Response(archive, { status: 200 }) });
      const { handle } = load(net as (req: Request) => Promise<Response>);
      expect(await (await handle(new Request(`${scope}api/v1/read/chapters/7/pages/3`), scope)!).text()).toBe("from-server");
      expect(await (await handle(new Request(`${scope}api/v1/read/chapters/7/pages/3`), scope)!).text()).toBe("from-server");
      expect(asked.filter((u) => u.startsWith("https://bucket.example/")).length).toBe(1);
    });
  });
});
