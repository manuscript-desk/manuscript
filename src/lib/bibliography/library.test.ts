import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { entryLabel, insertEntry, normaliseDoi, parseLibrary, removeEntry } from "./library";

const text = fs.readFileSync(path.join(import.meta.dirname, "fixtures/library.bib"), "utf8");

it("reads real registry entries, nested fields, strings, quotes and comments", () => {
  const parsed = parseLibrary(text);
  expect(parsed.problems).toEqual([]);
  expect(parsed.entries.map((entry) => [entry.key, entryLabel(entry.fields)])).toEqual([["song2023eeg", "Song et al. 2023"], ["rashid2018eeg", "Rashid et al. 2018"]]);
  const withString = '@string{journal = "Sensors"}\n@comment{Ignored {nested} text}\n' + text.replace("journal = {Sensors}", "journal = journal").replace("{3721}", '"3721"');
  expect(parseLibrary(withString).entries[1].fields.journal).toBe("Sensors");
});

it("reports duplicate keys, DOI aliases and the line where an entry is unclosed", () => {
  const first = parseLibrary(text).entries[0];
  const duplicate = text.slice(first.from, first.to);
  expect(parseLibrary(text + duplicate).problems).toContainEqual({ kind: "duplicateKey", key: first.key, lines: [1, 24] });
  const alias = duplicate.replace("song2023eeg", "song2023alias").replace("10.1109/tnsre.2022.3230250", "https://doi.org/10.1109/TNSRE.2022.3230250");
  expect(parseLibrary(text + alias).problems).toContainEqual({ kind: "duplicateDoi", doi: "10.1109/tnsre.2022.3230250", keys: ["song2023eeg", "song2023alias"] });
  expect(parseLibrary(text.slice(0, -2)).problems).toEqual([{ kind: "unreadableLibrary", line: 12 }]);
});

it("removes and restores each real entry byte for byte", () => {
  for (const entry of parseLibrary(text).entries) {
    const removed = removeEntry(text, entry.key)!;
    expect(parseLibrary(removed.text).entries.some((other) => other.key === entry.key)).toBe(false);
    expect(insertEntry(removed.text, removed.removed, removed.after)).toBe(text);
    expect(insertEntry(text, removed.removed, removed.after)).toBeNull();
  }
});

it("reads a lone quote inside braces and labels corporate authors whole", () => {
  const quoted = '@article{a2020,\n  title = {The 5" floppy},\n  author = {{World Health Organization}},\n  year = {2020},\n}\n\n' + text;
  const parsed = parseLibrary(quoted);
  expect(parsed.problems).toEqual([]);
  expect(parsed.entries.map((entry) => entry.key)).toEqual(["a2020", "song2023eeg", "rashid2018eeg"]);
  expect(entryLabel(parsed.entries[0].fields)).toBe("World Health Organization 2020");
  expect(entryLabel({ author: "{Barnes and Noble} and Smith, Jo", year: "2021" })).toBe("Barnes and Noble 2021");
});

it("reads comments with a lone quote, entries in parentheses and braced name parts", () => {
  const extra = '@comment{jabref-meta: groups "x}\n\n@article(b2020, title = {He said "hi (y}, author = {{van} Dyke, Jo}, year = 2020)\n\n';
  const parsed = parseLibrary(extra + text);
  expect(parsed.problems).toEqual([]);
  expect(parsed.entries.map((entry) => entry.key)).toEqual(["b2020", "song2023eeg", "rashid2018eeg"]);
  expect(entryLabel(parsed.entries[0].fields)).toBe("van Dyke 2020");
  expect(entryLabel({ author: "Jo {de la Cruz}", year: "2019" })).toBe("de la Cruz 2019");
});

it("removes the last entry without leaving a blank line, and restores it byte for byte", () => {
  const last = parseLibrary(text).entries.at(-1)!;
  const removed = removeEntry(text, last.key)!;
  expect(removed.text.endsWith("}\n")).toBe(true);
  expect(removed.text.endsWith("\n\n")).toBe(false);
  expect(insertEntry(removed.text, removed.removed, removed.after)).toBe(text);
});

it.each([
  ["doi:10.3390/S18113721", "10.3390/s18113721"],
  ["https://doi.org/10.3390/s18113721", "10.3390/s18113721"],
  ["arXiv:2301.12345", "10.48550/arxiv.2301.12345"],
  ["https://arxiv.org/abs/2301.12345v2", "10.48550/arxiv.2301.12345v2"],
  ["https://example.org/10.3390/s18113721", null], ["a title", null],
])("normalises %s", (value, expected) => expect(normaliseDoi(value)).toBe(expected));
