import { describe, expect, it } from "vitest";
import { parseLibrary } from "@/lib/bibliography/library";
import type { QuoteEvidence } from "@/lib/bibliography/types";
import { compareRecord } from "./check";
import { entryEvidence, entryInput, evidenceKey, pdfEvidence, quoteEvidence, recordEvidence } from "./evidence";
import type { SourceRecord } from "./records";

const library = `@article{song2023eeg,
  author = {Song, Yonghao and Zheng, Qingqing and Liu, Bingchuan and Gao, Xiaorong},
  title = {{EEG} Conformer: Convolutional Transformer for {EEG} Decoding and Visualization},
  journal = {IEEE Transactions on Neural Systems and Rehabilitation Engineering},
  year = {2023},
  doi = {10.1109/tnsre.2022.3230250},
}
`;
const entry = parseLibrary(library).entries[0];
const title = "EEG Conformer: Convolutional Transformer for EEG Decoding and Visualization\nYonghao Song, Qingqing Zheng, Bingchuan Liu and Xiaorong Gao";
const pages = [`${title}\nAbstract. Decoding EEG is hard.`, "Results. Conformer is a lightweight solution for EEG decoding without pre-training.", "Discussion. The method cannot utilize useful information from other subjects."];
const note = (lines: string[]) => `# EEG Conformer\n\n## Quotes\n\n${lines.join("\n")}\n\n## Follow-up\n`;
const record: SourceRecord = {
  kind: "registry", doi: "10.1109/tnsre.2022.3230250", type: "journal-article", bibtexTypes: ["article"],
  title: "EEG Conformer: Convolutional Transformer for EEG Decoding and Visualization", subtitle: null,
  authors: [{ family: "Song" }, { family: "Zheng" }, { family: "Liu" }, { family: "Gao" }],
  year: 2023, containers: ["IEEE Transactions on Neural Systems and Rehabilitation Engineering"], volume: null, issue: null, firstPage: null,
};
const checked = (comparison: ReturnType<typeof compareRecord>) => ({ ...comparison, source: "doi.org" as const, ref: "doi:10.1109/tnsre.2022.3230250", readAt: "2026-11-26T10:00:00.000Z" });

describe("record evidence", () => {
  it("keeps a match and names every field that differs", () => {
    expect(recordEvidence(checked(compareRecord(entry, record)))).toEqual({ state: "matches", source: "doi.org", readAt: "2026-11-26T10:00:00.000Z" });
    expect(recordEvidence(checked(compareRecord(entry, { ...record, year: 2022, title: "Another title" })))).toEqual({ state: "differs", source: "doi.org", readAt: "2026-11-26T10:00:00.000Z", fields: ["title", "year"] });
  });
});

describe("PDF evidence", () => {
  it("names the same paper, a doubtful one, a different paper and a PDF with no text layer", () => {
    expect(pdfEvidence(pages, entry)).toEqual({ state: "same-paper" });
    const doubtful = pdfEvidence([`${title}\nhttps://doi.org/10.1000/other.2023`, ""], entry);
    expect(doubtful.state).toBe("doubtful");
    expect(doubtful.state === "doubtful" && doubtful.reasons.length).toBe(1);
    expect(pdfEvidence(["A paper about something else\nA. Nobody"], entry)).toEqual({ state: "different-paper" });
    expect(pdfEvidence(["", " \n "], entry)).toEqual({ state: "no-text" });
  });

  it("names an entry with no author, as check_source does, instead of calling its PDF another paper", () => {
    const anonymous = parseLibrary(library.replace(/ {2}author = .*\n/, "")).entries[0];
    expect(pdfEvidence(pages, anonymous)).toEqual({ state: "no-author" });
    expect(entryEvidence({ record: { state: "not-checked" }, pdf: { state: "no-author" }, quotes: { state: "checked", found: 1, notFound: [] }, quoteLines: 1 })?.quotes)
      .toEqual({ state: "not-checked", lines: 1, reason: "pdf" });
  });

  it("judges the page snapshot of an @online entry with no DOI by its title near the top of page one, as check_source does", () => {
    const online = parseLibrary("@online{who2024photonic, title = {Photonic}, date = {2024-02-07}, url = {https://www.who.int/news-room/fact-sheets/detail/photonic}}\n").entries[0];
    const print = (title: string, fact: string) => [`${title}\n7 February 2024\nKey facts\n${fact}, making it one of the most common neurological diseases globally.`];
    const same = print("Photonic", "Around 50 million people worldwide have photonic");
    expect(pdfEvidence(same, online)).toEqual({ state: "same-paper" });
    expect(pdfEvidence(print("Stroke", "This fact sheet is about another condition"), online)).toEqual({ state: "different-paper" });
    const quotes = quoteEvidence(same, note(['- "Around 50 million people worldwide have photonic" (p. 1).']), "who2024photonic");
    expect(entryEvidence({ record: { state: "not-checked" }, pdf: pdfEvidence(same, online), quotes, quoteLines: 1 })?.quotes).toEqual({ state: "checked", found: 1, notFound: [] });
  });
});

describe("quote evidence", () => {
  it("counts lines found on their stated page and lists the rest with the reason", () => {
    const text = note([
      '- "Conformer is a lightweight solution for EEG decoding without pre-training." (p. 2)',
      '- "The method cannot utilize useful information from other subjects." (p. 2).',
      '- "Conformer is a heavyweight solution for EEG decoding without pre-training." (p. 2).',
      '- "Decoding EEG" (p. 1).',
    ]);
    expect(quoteEvidence(pages, text, "song2023eeg")).toEqual({ state: "checked", found: 1, notFound: [
      { quote: "The method cannot utilize useful information from other subjects.", at: { first: 2, last: 2 }, state: "other-page", foundAt: { first: 3, last: 3 } },
      { quote: "Conformer is a heavyweight solution for EEG decoding without pre-training.", at: { first: 2, last: 2 }, state: "not-found" },
      { quote: "Decoding EEG", at: { first: 1, last: 1 }, state: "too-short" },
    ] });
  });

  it("counts a line with a page range as found anywhere inside that range, and names a hit that leaves it", () => {
    const text = note([
      '- "Conformer is a lightweight solution for EEG decoding" (pp. 1–2).',
      '- "Conformer is a lightweight solution for EEG decoding" (pp. 2–3).',
      '- "The method cannot utilize useful information from other subjects." (pp. 1–2).',
    ]);
    expect(quoteEvidence(pages, text, "song2023eeg")).toEqual({ state: "checked", found: 2, notFound: [
      { quote: "The method cannot utilize useful information from other subjects.", at: { first: 1, last: 2 }, state: "other-page", foundAt: { first: 3, last: 3 } },
    ] });
  });

  it("names a line longer than the tool takes as too long, not too short", () => {
    const long = `Conformer is a lightweight solution ${"for EEG decoding ".repeat(60)}`.trim();
    expect(long.length).toBeGreaterThan(1000);
    expect(quoteEvidence(pages, note([`- "${long}" (p. 2).`]), "song2023eeg")).toEqual({ state: "checked", found: 0, notFound: [
      { quote: long, at: { first: 2, last: 2 }, state: "too-long" },
    ] });
  });

  it("reads only lines under ## Quotes and has none for a note without them", () => {
    expect(quoteEvidence(pages, "# EEG Conformer\n\n- \"Conformer is a lightweight solution for EEG decoding without pre-training.\" (p. 2).\n", "song2023eeg")).toEqual({ state: "none" });
    expect(quoteEvidence(pages, note(['- "A short quote worth citing" (p. N).']), "song2023eeg")).toEqual({ state: "none" });
  });
});

describe("entry evidence", () => {
  const notChecked = { state: "not-checked" } as const;
  it("stays quiet with no PDF, no note and no record check", () => {
    expect(entryEvidence({ record: notChecked, pdf: { state: "none" }, quotes: null, quoteLines: 0 })).toBeNull();
    expect(entryEvidence({ record: { state: "matches", source: "doi.org", readAt: "2026-11-26T10:00:00.000Z" }, pdf: { state: "none" }, quotes: null, quoteLines: 0 })?.quotes).toEqual({ state: "none" });
  });

  it("leaves quotes not checked without a PDF of this paper, or while its check waits", () => {
    const quotes: QuoteEvidence = { state: "checked", found: 2, notFound: [] };
    expect(entryEvidence({ record: notChecked, pdf: { state: "none" }, quotes: { state: "none" }, quoteLines: 2 })?.quotes).toEqual({ state: "not-checked", lines: 2, reason: "no-pdf" });
    expect(entryEvidence({ record: notChecked, pdf: { state: "different-paper" }, quotes, quoteLines: 2 })?.quotes).toEqual({ state: "not-checked", lines: 2, reason: "pdf" });
    expect(entryEvidence({ record: notChecked, pdf: { state: "not-checked" }, quotes, quoteLines: 2 })?.quotes).toEqual({ state: "not-checked", lines: 2, reason: "pending" });
    expect(entryEvidence({ record: notChecked, pdf: { state: "not-checked", reason: "store" }, quotes, quoteLines: 2 })?.quotes).toEqual({ state: "not-checked", lines: 2, reason: "store" });
    expect(entryEvidence({ record: notChecked, pdf: { state: "same-paper" }, quotes, quoteLines: 2 })).toEqual({ record: notChecked, pdf: { state: "same-paper" }, quotes });
  });
});

it("keys each result by every input and the evidence version", () => {
  const base = evidenceKey("quotes", { pdf: "a".repeat(64), note: "note" });
  expect(base).toMatch(/^[\da-f]{64}$/);
  expect(evidenceKey("quotes", { note: "note", pdf: "a".repeat(64) })).toBe(base);
  expect(evidenceKey("quotes", { pdf: "b".repeat(64), note: "note" })).not.toBe(base);
  expect(evidenceKey("quotes", { pdf: "a".repeat(64), note: "note." })).not.toBe(base);
  expect(evidenceKey("pdf", { pdf: "a".repeat(64), note: "note" })).not.toBe(base);
  const withMacro = parseLibrary(`@string{t = {Other}}\n@article{song2023eeg, title = t, year = {2023}}\n`).entries[0];
  const plain = parseLibrary(`@string{t = {EEG}}\n@article{song2023eeg, title = t, year = {2023}}\n`).entries[0];
  expect(entryInput(`@string{t = {Other}}\n@article{song2023eeg, title = t, year = {2023}}\n`, withMacro)).not.toBe(entryInput(`@string{t = {EEG}}\n@article{song2023eeg, title = t, year = {2023}}\n`, plain));
});
