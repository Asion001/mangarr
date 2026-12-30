import { describe, expect, it } from "vitest";
import { defaultModels, defaultPages, firstSides, modelLabel } from "./modelPicks";

describe("compare models", () => {
  it("picks pages that exist, once each", () => {
    expect(defaultPages(0)).toEqual([]);
    expect(defaultPages(1)).toEqual([0]);
    expect(defaultPages(2)).toEqual([0, 1]);
    expect(defaultPages(20)).toEqual([1, 10, 18]);
  });
  it("starts with the models in use and the test ones, at least two", () => {
    const models = [{ name: "a" }, { name: "b" }, { name: "c", test: true }];
    expect(defaultModels(models, ["b", "gone"])).toEqual(["b", "c"]);
    expect(defaultModels(models.slice(0, 2), ["b", "b"])).toEqual(["b", "a"]);
  });
  it("falls back to a model's id", () => {
    expect(modelLabel("realcugan")).toBe("Real-CUGAN");
    expect(modelLabel("something-new")).toBe("something-new");
  });
  it("shows the first two finished models, or one beside the original", () => {
    expect(firstSides([])).toEqual({ left: "", right: "" });
    expect(firstSides(["a"])).toEqual({ left: "", right: "a" });
    expect(firstSides(["a", "b", "c"])).toEqual({ left: "a", right: "b" });
  });
});
