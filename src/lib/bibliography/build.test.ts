import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { readInputs, readNumbers } from "./build";

const fixture = (name: string) => fs.readFileSync(path.join(import.meta.dirname, "fixtures", name), "utf8");

it("reads the measured thesis order and takes only the first list", () => {
  expect(readNumbers(fixture("thesis.bbl"), fixture("thesis.aux"))).toEqual({ rashid2018eeg: 1, song2023eeg: 2 });
  expect(readNumbers(fixture("two-lists.bbl"), fixture("two-lists.aux"))).toEqual({ rashid2018eeg: 1, song2023eeg: 2, zeta2001x: 3 });
});

it("prefers deferred numbers and skips shorthand entries in ordinary lists", () => {
  expect(readNumbers(fixture("deferred.bbl"), fixture("deferred.aux"))).toEqual({ song2023eeg: 1 });
  expect(readNumbers(fixture("thesis.bbl").replace("\\entry{rashid2018eeg}{article}{}{}", "\\entry{rashid2018eeg}{article}{}{}\n\\field{shorthand}{R}"), "")).toEqual({ song2023eeg: 1 });
});

it("records the measured thesis inputs and excludes includeonly omissions", () => {
  const editable = new Set(["introduction", "literature-review", "chapter-1", "chapter-2", "chapter-3", "discussion", "conclusion"].map((name) => `thesis/chapters/${name}.tex`));
  expect(readInputs(fixture("thesis.inputs"), "/private/tmp/arena-bibliography/candidate-1/scratch/repo", editable)).toEqual([...editable].sort());
  expect(readInputs(fixture("deferred.inputs"), "/private/tmp/arena-bibliography/candidate-1/scratch/b", new Set(["thesis/chapters/one.tex"]))).toEqual([]);
});
