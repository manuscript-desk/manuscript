import { expect, it } from "vitest";
import { expectationError, normalisedWords, RESEARCH_TOOLS } from "./tools";

it.each([
  { title: "2019 2020" },
  { title: "Photonic" },
  { title: "x".repeat(501) },
  { title: 42 },
  { title: "Photonic burden", author: "x".repeat(301) },
  { title: "Photonic burden", author: "" },
  { title: "Photonic burden", author: "...?!" },
  { title: "Photonic burden", author: "one two three four five six seven" },
])("refuses an unusable expectation %j", (expectation) => {
  expect(expectationError(expectation)).not.toBeNull();
});

it.each([{ title: "Photonic burden" }, { title: "Photonic", author: "WHO" }, { title: "2019 photonic", author: "Newton" }])("accepts enough identifying words in %j", (expectation) => {
  expect(expectationError(expectation)).toBeNull();
});

it("normalises letter words without counting years as title words", () => {
  expect(normalisedWords("Łukasz Søren Đorđević Ægir Œberg 2019")).toEqual(["lukasz", "soren", "dordevic", "aegir", "oeberg"]);
});

it("titles an import from its expectation alone", () => {
  expect(RESEARCH_TOOLS.add_source.title({ expect: { title: "Photonic burden" } })).toBe("Add source and open PDF: Photonic burden");
});

it("names the page rule of an @online entry with no DOI in the check_source description", () => {
  expect(RESEARCH_TOOLS.check_source.description).toContain("for an @online entry with no DOI only that its title is near the top of page 1, with no author check, even for a PDF saved there by hand");
});
