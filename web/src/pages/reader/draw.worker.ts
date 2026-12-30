/** Draws pages into bitmaps away from the page's own thread, one at a time. */
type Job = { id: number; url: string; width: number } | { id: number; drop: true };
const scope = self as unknown as { onmessage: ((e: MessageEvent<Job>) => void) | null; postMessage: (message: unknown, transfer?: Transferable[]) => void };

/** Tall strips are cut into slices, as a canvas can only be so high. */
const SLICE = 2048;
/** Each slice runs on under the next one, so no line shows between them. */
const OVERLAP = 2;
const dropped = new Set<number>();
let queue = Promise.resolve();

async function draw(id: number, url: string, width: number) {
  const r = await fetch(url, { cache: "force-cache", credentials: "same-origin" });
  if (!r.ok) throw new Error(`page answered ${r.status}`);
  let whole = await createImageBitmap(await r.blob());
  if (whole.width > width) {
    const full = whole;
    whole = await createImageBitmap(full, { resizeWidth: width, resizeQuality: "high" });
    full.close();
  }
  const parts: ImageBitmap[] = [];
  for (let y = 0; y < whole.height; y += SLICE) parts.push(await createImageBitmap(whole, 0, y, whole.width, Math.min(SLICE + OVERLAP, whole.height - y)));
  const height = whole.height;
  whole.close();
  scope.postMessage({ id, parts, height, slice: SLICE }, parts);
}

scope.onmessage = ({ data }) => {
  if ("drop" in data) {
    dropped.add(data.id);
    return;
  }
  queue = queue.then(async () => {
    try {
      if (!dropped.has(data.id)) await draw(data.id, data.url, data.width);
    } catch {
      scope.postMessage({ id: data.id });
    }
    dropped.delete(data.id);
  });
};
