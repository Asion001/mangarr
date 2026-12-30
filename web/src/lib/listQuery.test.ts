import { describe, expect, it } from "vitest";
import { filterRows, parseQuery, readNumbers, serverQuery, setRules, showNumbers, suggest, type FilterField } from "./listQuery";
import fixture from "./listQuery.cases.json";

type Row = (typeof fixture.rows)[number];
const fields = fixture.fields.map((f) => ({ ...f, label: f.key, get: (r: Row) => r[f.key as keyof Row] })) as FilterField<Row>[];

describe("filterRows", () => {
  it.each(fixture.cases)("$text", ({ text, ids }) => {
    expect(filterRows(fixture.rows, text, fields, (r) => r.title).map((r) => r.id)).toEqual(ids);
  });
});

describe("the filter panel's side", () => {
  it("rewrites one field and leaves the rest of the text", () => {
    expect(setRules('steel chapter>2 status=failed chapter<5 source="a b"', "chapter", [">8"])).toBe('steel status=failed source="a b" chapter>8');
    expect(setRules("chapter>2", "chapter", [])).toBe("");
  });
  it("reads and shows number fields", () => {
    expect(readNumbers("> 2 <5 !=3")).toEqual([">2", "<5", "!=3"]);
    expect(readNumbers("8")).toEqual(["=8"]);
    expect(readNumbers(">1.5gb")).toEqual([">1.5gb"]);
    expect(readNumbers(">")).toEqual([]);
    expect(showNumbers(parseQuery("chapter>2 chapter<5", fields).rules)).toBe(">2 <5");
  });
  it("sends the server its own names", () => {
    const by: FilterField<never>[] = [{ key: "by", label: "By", kind: "choice", options: [{ value: "reader one", label: "Reader One", send: "12" }] }];
    expect(serverQuery('steel by="Reader One"', by)).toBe("by=12 steel");
  });
});

describe("suggest", () => {
  const status: FilterField<never>[] = [
    { key: "status", label: "Status", kind: "choice", options: [{ value: "failed", label: "Failed" }, { value: "queued", label: "Queued" }] },
    { key: "chapter", label: "Chapter", kind: "number" },
  ];
  const next = (text: string) => suggest(text, status, () => "").map((s) => s.next);
  it("offers fields, then values", () => {
    expect(next("")).toEqual(["status=", "chapter"]);
    expect(next("steel sta")).toEqual(["steel status="]);
    expect(next("status=f")).toEqual(["status=failed "]);
    expect(next("status=failed,")).toEqual(["status=failed,queued "]);
    expect(next("status=failed")).toEqual([]);
  });
  it("finds values by a plain word, or by their middle after the sign", () => {
    expect(next("steel que")).toEqual(["steel status=queued "]);
    expect(next("status=ue")).toEqual(["status=queued "]);
    expect(next("lantern")).toEqual([]);
  });
  it("offers the signs of a number field", () => {
    expect(next("chapter")).toEqual(["chapter>", "chapter<", "chapter="]);
  });
  it("offers every field, not only the first few", () => {
    const many = Array.from({ length: 20 }, (_, i): FilterField<never> => ({ key: `f${i}`, label: `F${i}`, kind: "text" }));
    expect(suggest("", many, () => "")).toHaveLength(20);
  });
});
