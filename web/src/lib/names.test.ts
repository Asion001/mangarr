import { afterEach, describe, expect, it } from "vitest";
import { loadCatalog, setLocale } from "./i18n/core";
import { chapterState, commandStatus, formatName, seriesStatus, taskName, triggerText, words } from "./names";

describe("names for people", () => {
  afterEach(() => setLocale("en"));

  it("splits internal names into words", () => {
    expect(words("DiskScan")).toBe("Disk scan");
    expect(words("InstallImportExtensions")).toBe("Install import extensions");
    expect(words("externalLookup")).toBe("External lookup");
    expect(words("some-new_trigger")).toBe("Some new trigger");
    expect(words("Backup")).toBe("Backup");
    expect(words("")).toBe("");
  });

  it("names tasks in the interface language", async () => {
    expect(taskName("SyncReadProgress")).toBe("Sync read progress");
    await loadCatalog();
    setLocale("ru");
    expect(taskName("DiskScan")).toBe("Проверка диска");
    setLocale("uk");
    expect(taskName("DiskScan")).toBe("Перевірка диска");
    expect(taskName("SomethingNew")).toBe("Something new");
  });

  it("names what started a run", () => {
    expect(triggerText("scheduled")).toBe("Scheduled");
    expect(triggerText("manual · mika")).toBe("Manual · mika");
    expect(triggerText("series-add")).toBe("Title added");
    expect(triggerText("not-listed")).toBe("Not listed");
  });

  it("reads states, statuses and formats", () => {
    expect(chapterState("imported")).toBe("downloaded");
    expect(commandStatus("orphaned")).toBe("interrupted");
    expect(seriesStatus("ongoing")).toBe("Ongoing");
    expect(formatName("oneshot")).toBe("One-shot");
    expect(formatName("ONE_SHOT")).toBe("One-shot");
    expect(formatName("manhwa")).toBe("Manhwa");
  });
});
