import { expect, it } from "vitest";
import {
  EMPTY_SCHEDULE, expiredHistory, isFinderMetadata, markPassComplete, nextStep, parseBackupPath, parseIcloudPlaceholder,
  shouldHoldForMassDeletion, stepSchedule, type GenerationId, type Sealed,
} from "./model";

it.each([
  "thesis/main.tex", "notes/café.md", "sources/a.pdf", "figures/a.svg", "findings/a.tsv",
  "references/refs.bib", "project-words.txt", "manuscript/canvas/board.json", "manuscript/canvas/cards/a-2.json",
])("allows %s", (file) => { expect(parseBackupPath(file)).toBe(file); });

it.each([
  ".git/config", "README.md", "manuscript/canvas/cards/A.json", "manuscript/canvas/cards/-bad.json",
  "manuscript/canvas/cards/id.json/extra", "thesis/../notes/a.md", "notes/.env.private", "thesis/BuILd-debug/a.tex",
  "thesis/build/main.pdf", "references/Node_Modules/a", "thesis/main.Synctex.GZ",
  "thesis/main.AUX", "figures/a.tmp/cover.png", "notes/draft~",
])("denies %s", (file) => { expect(parseBackupPath(file)).toBeNull(); });

it.each([
  ["backslash in thesis path", "thesis/a\\b.tex"],
  ["backslash in notes path", "notes/a\\b.md"],
  ["NUL in name", "thesis/main\u0000.tex"],
  ["newline in name", "thesis/main\n.tex"],
])("denies invalid path (%s)", (_label, file) => { expect(parseBackupPath(file)).toBeNull(); });

it("recognises a placeholder without treating traversal as a filename", () => {
  expect(parseIcloudPlaceholder(".cover.pdf.icloud")).toBe("cover.pdf");
  expect(parseIcloudPlaceholder("..manuscript-backup.json.icloud")).toBe(".manuscript-backup.json");
  expect(parseIcloudPlaceholder("cover.pdf.icloud")).toBeNull();
  expect(parseIcloudPlaceholder("../cover.pdf.icloud")).toBeNull();
  expect(parseIcloudPlaceholder("...icloud")).toBeNull();
  expect(parseIcloudPlaceholder("....icloud")).toBeNull();
});

it("matches only exact Finder metadata names", () => {
  expect(isFinderMetadata(".DS_Store")).toBe(true);
  expect(isFinderMetadata("._main.tex")).toBe(true);
  expect(isFinderMetadata(".ds_store")).toBe(false);
  expect(isFinderMetadata(".DS_STORE")).toBe(false);
  expect(isFinderMetadata("DS_Store")).toBe(false);
});

it("holds independent thresholds for deletion and replacing main with an empty file", () => {
  const files = (count: number) => new Map(Array.from({ length: count }, (_, i) => [`notes/${i}`, { bytes: 1 }]));
  expect(shouldHoldForMassDeletion(files(4), files(0))).toBe(false);
  expect(shouldHoldForMassDeletion(files(17), files(12))).toBe(false);
  expect(shouldHoldForMassDeletion(files(16), files(11))).toBe(true);
  expect(shouldHoldForMassDeletion(files(10), files(6))).toBe(false);
  const main = (bytes: number) => new Map([["thesis/main.tex", { bytes }]]);
  expect(shouldHoldForMassDeletion(main(1), main(0))).toBe(true);
  expect(shouldHoldForMassDeletion(main(1), files(0))).toBe(true);
  expect(shouldHoldForMassDeletion(main(0), files(0))).toBe(false);
});

it("keeps the parent and the newest optional generation per UTC date within the budget", () => {
  const entries = [
    { id: "p", capturedAt: "2026-11-21T00:00:00Z", totalBytes: 50 },
    { id: "a", capturedAt: "2026-11-29T00:00:00Z", totalBytes: 20 },
    { id: "b", capturedAt: "2026-11-28T19:00:00-05:00", totalBytes: 20 },
    { id: "c", capturedAt: "2026-11-28T02:00:00Z", totalBytes: 20 },
    { id: "d", capturedAt: "2026-11-27T00:00:00Z", totalBytes: 20 },
  ].map((entry) => ({ ...entry, id: entry.id as GenerationId }));
  const history = new Map(entries.map((entry) => [entry.id, entry]));
  expect(expiredHistory(history, { parent: entries[0].id }, 2, 80)).toEqual(["a", "c", "d"]);
  expect(expiredHistory(history, { parent: entries[0].id }, 2, 1)).toEqual(["b", "a", "c", "d"]);
});

it("runs at startup, then observes the quiet window and the maximum wait", () => {
  expect(stepSchedule(EMPTY_SCHEDULE, { now: 0, changed: false }).run).toBe(true);
  let schedule = markPassComplete(EMPTY_SCHEDULE, 0, true);
  schedule = stepSchedule(schedule, { now: 15_000, changed: true }).schedule;
  expect(stepSchedule(schedule, { now: 60_000, changed: false, periodic: true }).run).toBe(false);
  expect(stepSchedule(schedule, { now: 75_000, changed: false }).run).toBe(true);
  for (let time = 45_000; time < 315_000; time += 30_000) {
    const step = stepSchedule(schedule, { now: time, changed: true });
    expect(step.run).toBe(false);
    schedule = step.schedule;
  }
  expect(stepSchedule(schedule, { now: 315_000, changed: true }).run).toBe(true);
});

it("backs off failed passes up to fifteen minutes and lets a manual request through", () => {
  let now = 0;
  let schedule = EMPTY_SCHEDULE;
  for (const minutes of [1, 2, 4, 8, 15, 15]) {
    schedule = markPassComplete(schedule, now, false);
    expect(stepSchedule(schedule, { now: now + 1, changed: true, forced: true }).run).toBe(true);
    now += minutes * 60_000;
    expect(stepSchedule(schedule, { now: now - 1, changed: true }).run).toBe(false);
    expect(stepSchedule(schedule, { now, changed: false }).run).toBe(true);
  }
});

it("halts if a partial stage cannot explain a missing Latest or a seal has the wrong parent", () => {
  const archived = { id: "one" as GenerationId, parent: null } as Sealed;
  const unrelated = { id: "two" as GenerationId, parent: null } as Sealed;
  const history = new Map([[archived.id, archived]]);
  expect(nextStep({ latest: null, history, stage: { kind: "partial-owned" }, retiring: "none" })).toEqual({ kind: "pause" });
  expect(nextStep({ latest: archived, history: new Map(), stage: { kind: "sealed", seal: unrelated }, retiring: "none" })).toEqual({ kind: "pause" });
});
