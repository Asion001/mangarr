import { useEffect, useState } from "react";

/**
 * Pages held fully drawn. Safari decodes a big image only as it nears the
 * screen, so a page loaded long ago can still show late. Here the pages
 * coming up are drawn into canvases beforehand, in a worker, and laid over
 * their images; the image stays below for whenever there's no canvas.
 */
type Draw = (url: string, width: number, done: (canvases: HTMLCanvasElement[] | null) => void) => () => void;
type Job = { url: string; width: number; pixels: number; done: (canvases: HTMLCanvasElement[]) => void; canvases?: HTMLCanvasElement[] };

/** Pixels held at once, at 4 bytes each: about 130 MB, some four long pages. */
export const MAX_PIXELS = 32_000_000;

/** DrawnPages draws pages in the order asked, as far as the memory allows. */
export class DrawnPages {
  private waiting: Job[] = [];
  private held = 0;

  constructor(private readonly draw: Draw, private readonly max = MAX_PIXELS) {}

  /** ask wants a page drawn; the returned function frees it (or gives up on it). */
  ask(url: string, width: number, height: number, done: (canvases: HTMLCanvasElement[]) => void): () => void {
    const pixels = width * height;
    if (pixels > this.max) return () => undefined;
    const job: Job = { url, width, pixels, done };
    let stop: (() => void) | null = null;
    const start = () => {
      stop = this.draw(url, width, (canvases) => {
        if (!canvases) return;
        job.canvases = canvases;
        done(canvases);
      });
    };
    this.starts.set(job, start);
    this.waiting.push(job);
    this.next();
    return () => {
      if (!this.starts.has(job) && !stop) return;
      this.starts.delete(job);
      if (stop) {
        stop();
        stop = null;
        // Safari keeps a removed canvas's memory for a while unless it's emptied
        for (const c of job.canvases ?? []) c.width = c.height = 0;
        this.held -= pixels;
      } else this.waiting = this.waiting.filter((j) => j !== job);
      this.next();
    };
  }

  private readonly starts = new Map<Job, () => void>();

  private next() {
    while (this.waiting.length && this.held + this.waiting[0].pixels <= this.max) {
      const job = this.waiting.shift()!;
      this.held += job.pixels;
      const start = this.starts.get(job);
      this.starts.delete(job);
      start?.();
    }
  }
}

/** drawsLate is Safari's engine (every browser on an iPhone or iPad too) with what drawing ahead needs. */
export const drawsLate = (ua = navigator.userAgent) =>
  /AppleWebKit/.test(ua) && !/Chrome|Chromium|Android/.test(ua) && typeof Worker !== "undefined" && typeof createImageBitmap !== "undefined" && typeof ImageBitmapRenderingContext !== "undefined";

/** A page cut into slices, each starting `slice` below the one before; none if drawing failed. */
type Answer = { id: number; parts?: ImageBitmap[]; height: number; slice: number };

let worker: Worker | null = null;
let lastId = 0;
const answers = new Map<number, (answer: Answer) => void>();

const inWorker: Draw = (url, width, done) => {
  if (!worker) {
    worker = new Worker(new URL("./draw.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }: MessageEvent<Answer>) => {
      const answer = answers.get(data.id);
      answers.delete(data.id);
      if (answer) answer(data);
      else data.parts?.forEach((p) => p.close());
    };
  }
  const id = ++lastId;
  answers.set(id, ({ parts, height, slice }) => {
    if (!parts) return done(null);
    done(parts.map((p, i) => {
      const c = document.createElement("canvas");
      c.width = p.width;
      c.height = p.height;
      c.style.cssText = `position:absolute;left:0;width:100%;top:${((i * slice) / height) * 100}%;height:${(p.height / height) * 100}%`;
      c.getContext("bitmaprenderer")?.transferFromImageBitmap(p);
      return c;
    }));
  });
  // resolved here: a worker's own address is another base
  worker.postMessage({ id, url: new URL(url, document.baseURI).href, width });
  return () => {
    if (answers.delete(id)) worker?.postMessage({ id, drop: true });
  };
};

const pages = new DrawnPages(inWorker);

/** useDrawn holds a loaded page drawn at a size (real pixels) while it's given one. */
export function useDrawn(url: string, width: number, height: number): HTMLCanvasElement[] | null {
  const [canvases, setCanvases] = useState<HTMLCanvasElement[] | null>(null);
  useEffect(() => {
    if (!width || !height) return;
    const free = pages.ask(url, width, height, setCanvases);
    return () => {
      setCanvases(null);
      free();
    };
  }, [url, width, height]);
  return canvases;
}
