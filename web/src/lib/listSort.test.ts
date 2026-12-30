import { describe, expect, it } from "vitest";
import { compareValues, nextSort, sortRows, type Column, type Grouping } from "./listSort";

describe("nextSort", () => {
  it("goes column, turned around, usual order", () => {
    const size = { id: "size", desc: true };
    expect(nextSort("", size)).toBe("-size");
    expect(nextSort("-size", size)).toBe("size");
    expect(nextSort("size", size)).toBe("");
    expect(nextSort("-size", { id: "name" })).toBe("name");
  });
  it("turns the usual order around first when it is already that column", () => {
    expect(nextSort("", { id: "time", desc: true }, "-time")).toBe("time");
    expect(nextSort("time", { id: "time", desc: true }, "-time")).toBe("");
  });
});

describe("sortRows", () => {
  type Row = { id: number; day: string; n: number | null };
  const rows: Row[] = [{ id: 1, day: "a", n: 2 }, { id: 2, day: "b", n: null }, { id: 3, day: "a", n: 10 }, { id: 4, day: "b", n: 1 }];
  const columns: Column<Row>[] = [{ id: "n", label: "N", text: (r) => String(r.n), sort: (r) => r.n }];
  const day: Grouping<Row> = { id: "day", label: "Day", key: (r) => r.day, head: (r) => r.day, desc: true };
  const ids = (list: Row[]) => list.map((r) => r.id);
  it("keeps empty values last both ways", () => {
    expect(ids(sortRows(rows, columns, "n", []))).toEqual([4, 1, 3, 2]);
    expect(ids(sortRows(rows, columns, "-n", []))).toEqual([3, 1, 4, 2]);
  });
  it("sorts inside the groups", () => {
    expect(ids(sortRows(rows, columns, "-n", [day]))).toEqual([4, 2, 3, 1]);
    expect(ids(sortRows(rows, columns, "", [day]))).toEqual([2, 4, 1, 3]);
  });
  it("orders numbers in words by their value", () => {
    expect(compareValues("Ch. 9", "Ch. 10")).toBeLessThan(0);
  });
});
