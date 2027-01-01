import { describe, expect, it } from "vitest";
import { defaultModels, defaultPages, firstSides, modelLabel, newProfileModels } from "./modelPicks";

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
  it("starts new profiles with the best model when a GPU that has it is there", () => {
    const catalog = (available: boolean, devices: string[]) => ({
      models: [{ name: "opencomic-balanced", sources: [{ name: "box", available }] }],
      sources: [{ name: "box", available, devices }, { name: "other", available: true, devices: ["GPU"] }],
    });
    expect(newProfileModels(catalog(true, ["GPU"]))).toEqual({ model: "opencomic-balanced", colorModel: "opencomic-balanced" });
    expect(newProfileModels(catalog(false, ["GPU"]))).toEqual({});
    expect(newProfileModels(catalog(true, ["llvmpipe (LLVM 17)"]))).toEqual({});
    expect(newProfileModels(catalog(true, []))).toEqual({});
    expect(newProfileModels()).toEqual({});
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
