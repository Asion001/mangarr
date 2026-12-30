import { expect, test } from "vitest";
import { DrawnPages } from "./drawn";

const setup = (max: number) => {
  const drawing: string[] = [];
  const stopped: string[] = [];
  const finish = new Map<string, () => void>();
  const canvas = { width: 10, height: 10 } as HTMLCanvasElement;
  const pages = new DrawnPages((url, _w, done) => {
    drawing.push(url);
    finish.set(url, () => done([canvas]));
    return () => void stopped.push(url);
  }, max);
  return { pages, drawing, stopped, finish, canvas };
};

test("draws only as many pages as fit, and the next once one is freed", () => {
  const { pages, drawing, finish, canvas } = setup(200);
  const freeA = pages.ask("a", 10, 10, () => undefined);
  pages.ask("b", 10, 10, () => undefined);
  pages.ask("c", 10, 10, () => undefined);
  expect(drawing).toEqual(["a", "b"]);
  finish.get("a")!();
  freeA();
  expect(canvas.width).toBe(0);
  expect(drawing).toEqual(["a", "b", "c"]);
  freeA(); // freeing twice frees once
  pages.ask("d", 10, 10, () => undefined);
  expect(drawing).toEqual(["a", "b", "c"]);
});

test("a page given up while waiting is never drawn, and one too big doesn't block the rest", () => {
  const { pages, drawing, stopped } = setup(100);
  const freeA = pages.ask("a", 10, 10, () => undefined);
  const freeB = pages.ask("b", 10, 10, () => undefined);
  pages.ask("huge", 100, 100, () => undefined);
  pages.ask("c", 10, 10, () => undefined);
  freeB();
  freeA();
  expect(stopped).toEqual(["a"]);
  expect(drawing).toEqual(["a", "c"]);
});
