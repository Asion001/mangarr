/** Short names people know the models by; a model without one shows its id. */
const names: Record<string, string> = {
  "waifu2x-cunet": "waifu2x CUnet",
  "waifu2x-anime": "waifu2x UpConv7",
  realcugan: "Real-CUGAN",
  "realesr-animevideov3": "Real-ESRGAN AnimeVideo",
  "realesrgan-x4plus-anime": "Real-ESRGAN x4plus",
  "opencomic-fast": "OpenComic Fast",
  "opencomic-balanced": "OpenComic Balanced",
};
export const modelLabel = (name: string) => names[name] ?? name;

/** MAX_PAGES is how many pages one run takes (the API's limit). */
export const MAX_PAGES = 6;

/** defaultPages picks a page after the cover, the middle one and a late one, counted from 0. */
export function defaultPages(count: number): number[] {
  if (count < 1) return [];
  return [...new Set([Math.min(1, count - 1), Math.floor(count / 2), Math.max(count - 2, 0)])].sort((a, b) => a - b);
}

/** defaultModels ticks the models worth a first look: those in use, then the test ones. */
export function defaultModels(models: { name: string; test?: boolean }[], inUse: string[]): string[] {
  const has = new Set(models.map((m) => m.name));
  const picked = [...new Set([...inUse.filter((n) => has.has(n)), ...models.filter((m) => m.test).map((m) => m.name)])];
  for (const m of models) if (picked.length < 2 && !picked.includes(m.name)) picked.push(m.name);
  return picked;
}

type Catalog = { models: { name: string; sources: { name: string; available: boolean }[] }[]; sources: { name: string; available: boolean; devices: string[] }[] };
/** best keeps screentone and lines cleanest, for black & white and color, but only runs on a GPU. */
const best = "opencomic-balanced";

/** newProfileModels are the models a new profile starts with: the best one when a GPU that has it is there now, else nothing to change. */
export function newProfileModels(catalog?: Catalog): { model?: string; colorModel?: string } {
  const gpus = new Set(catalog?.sources.filter((s) => s.available && s.devices.some((d) => !/llvmpipe|swiftshader/i.test(d))).map((s) => s.name));
  const here = catalog?.models.find((m) => m.name === best)?.sources.some((s) => s.available && gpus.has(s.name));
  return here ? { model: best, colorModel: best } : {};
}

/** ORIGINAL is the name of a page as it was, beside the models' names. */
export const ORIGINAL = "";

/** firstSides shows the first two models that are done, or the first beside the original. */
export function firstSides(done: string[]): { left: string; right: string } {
  if (done.length > 1) return { left: done[0], right: done[1] };
  return { left: ORIGINAL, right: done[0] ?? ORIGINAL };
}
