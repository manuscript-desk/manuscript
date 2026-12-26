import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appRoot } from "@/lib/app-root";
import { acquireLock, releaseLock } from "@/lib/lock";
import { requireLintTools } from "@/lib/figures/test-tools";
import { parseLibrary } from "@/lib/bibliography/library";
import { NOTE_TEMPLATE, parseQuoteLines, quoteDisplay, quoteLine, seedNote, withQuoteLine, writeQuoteLine } from "./quote-notes";
import { bundledReadPaperFile } from "./read-paper-path";
import { FIXTURE_NOTES, PAPER_A_KEY, PAPER_B_KEY } from "./test-fixtures";

const bundledTemplate = bundledReadPaperFile("assets/note-template.md");
const entry = parseLibrary("@article{song2023eeg, title={{EEG} Conformer: Convolutional Transformer}, author={Song, Yonghao}, year={2023}, doi={10.1109/TNSRE.2022.3230250}}\n").entries[0];
const quote = "Conformer is a lightweight solution for EEG decoding without pre-training.";
const p = (page: number) => ({ first: page, last: page });

const markdownlintBin = path.join(appRoot(), "node_modules/.bin/markdownlint-cli2");
const markdownlintConfig = path.join(appRoot(), "defaults/lint/.markdownlint-cli2.yaml");
const hasMarkdownlint = existsSync(markdownlintBin);

it.runIf(requireLintTools)("has the bundled markdownlint-cli2 that REQUIRE_LINT_TOOLS asks for", () => {
  expect(hasMarkdownlint, "REQUIRE_LINT_TOOLS is 1 but manuscript's markdownlint-cli2 is missing").toBe(true);
});

function expectLintClean(note: string, label?: string) {
  if (hasMarkdownlint || requireLintTools) expect(markdownlint(note), label).toBe("");
}

function markdownlint(note: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "quote-lint-"));
  try {
    writeFileSync(path.join(dir, "note.md"), note);
    execFileSync(markdownlintBin, ["note.md", "--config", markdownlintConfig], { cwd: dir, stdio: "pipe" });
    return "";
  } catch (error) {
    return String((error as { stderr?: Buffer }).stderr ?? error);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("withQuoteLine", () => {
  it("adds the template's line form after the last quote in the section", () => {
    const note = '# T\n\n## Quotes\n\n- "Other words worth citing" (p. 2).\n\n## Follow-up\n\n- None.\n';
    expect(withQuoteLine(note, `  “${quote}”\n`, p(9))).toEqual({
      changed: true,
      text: `# T\n\n## Quotes\n\n- "Other words worth citing" (p. 2).\n- "${quote}" (p. 9).\n\n## Follow-up\n\n- None.\n`,
    });
  });

  it("changes nothing for a line already there, with or without the final period or typographic marks", () => {
    const note = `## Quotes\n\n- "${quote}" (p. 9)\n`;
    expect(withQuoteLine(note, quote, p(9))).toEqual({ text: note, changed: false });
    expect(withQuoteLine(note, quote.replace("pre-training", "pre‐training"), p(9)).changed).toBe(false);
    expect(withQuoteLine(note, quote, p(8)).changed).toBe(true);
  });

  it("writes and reads a quote across a page break as pp. N–N+1", () => {
    const written = withQuoteLine("## Quotes\n", quote, { first: 1, last: 2 }).text;
    expect(written).toBe(`## Quotes\n\n- "${quote}" (pp. 1–2).\n`);
    expect(parseQuoteLines(written)).toEqual([{ quote, at: { first: 1, last: 2 } }]);
    expect(withQuoteLine(written.replace("–", "-"), quote, { first: 1, last: 2 }).changed).toBe(false);
    expect(withQuoteLine(written, quote, p(1)).changed).toBe(true);
  });

  it("makes the heading before Follow-up, at the end, or under an empty heading", () => {
    expect(withQuoteLine("# T\n\n## Limits\n\n- One.\n\n## Follow-up\n\n- None.\n", quote, p(9)).text)
      .toBe(`# T\n\n## Limits\n\n- One.\n\n## Quotes\n\n- "${quote}" (p. 9).\n\n## Follow-up\n\n- None.\n`);
    expect(withQuoteLine("# T\n\nText.", quote, p(9)).text).toBe(`# T\n\nText.\n\n## Quotes\n\n- "${quote}" (p. 9).\n`);
    expect(withQuoteLine("## Quotes\n\n## Follow-up\n", quote, p(9)).text).toBe(`## Quotes\n\n- "${quote}" (p. 9).\n\n## Follow-up\n`);
    expect(withQuoteLine("## Quotes\n## Follow-up\n", quote, p(9)).text).toBe(`## Quotes\n\n- "${quote}" (p. 9).\n\n## Follow-up\n`);
    expect(withQuoteLine("", quote, p(9)).text).toBe(`## Quotes\n\n- "${quote}" (p. 9).\n`);
  });

  it("seeds an arXiv eprint entry with the DOI arXiv gives it", async () => {
    const template = await fs.readFile(bundledTemplate, "utf8");
    const arxiv = parseLibrary("@online{vaswani2017attention, title={Attention Is All You Need}, author={Vaswani, Ashish}, year={2017}, eprinttype={arXiv}, eprint={1706.03762}}\n").entries[0];
    expect(seedNote(template, arxiv).split("\n")).toContain("- DOI: 10.48550/arxiv.1706.03762");
  });

  it("seeds a DOI line markdownlint passes from a DOI that holds link, bracket or emphasis text", async () => {
    const template = await fs.readFile(bundledTemplate, "utf8");
    for (const [doi, line] of [
      ["10.1234/https://example.com/a", "- DOI: 10.1234/<https://example.com/a>"],
      ["10.1890/0012-9658(2002)[0001:tfomsa]2.0.co;2", "- DOI: 10.1890/0012-9658(2002)\\[0001:tfomsa\\]2.0.co;2"],
      ["10.1002/(sici)1097-4636(199604)31:4<55::aid-jbm6>3.0.co;2-k", "- DOI: 10.1002/(sici)1097-4636(199604)31:4\\<55::aid-jbm6\\>3.0.co;2-k"],
      ["10.1234/a_b*c*`d`", "- DOI: 10.1234/a\\_b\\*c\\*\\`d\\`"],
      ["10.1234/www.x.org", "- DOI: 10.1234/www\\.x.org"],
      ["10.1109/TNSRE.2022.3230250", "- DOI: 10.1109/tnsre.2022.3230250"],
    ] as const) {
      const note = seedNote(template, { ...entry, fields: { ...entry.fields, doi } });
      expect(note.split("\n"), doi).toContain(line);
      expectLintClean(withQuoteLine(note, quote, p(9)).text, doi);
    }
  });

  it("replaces the template's example quote and leaves other sections alone", async () => {
    const template = await fs.readFile(bundledTemplate, "utf8");
    const note = seedNote(template, entry);
    expect(note.split("\n").slice(0, 5)).toEqual(["# EEG Conformer: Convolutional Transformer", "", "- Key: `song2023eeg`", "- DOI: 10.1109/tnsre.2022.3230250", "- PDF: `sources/papers/song2023eeg.pdf`"]);
    const written = withQuoteLine(note, quote, p(9)).text;
    expect(parseQuoteLines(written)).toEqual([{ quote, at: p(9) }]);
    expect(written).not.toContain("A short quote worth citing");
    expect(written.replace(quoteLine(quote, p(9)), '- "A short quote worth citing" (p. N).').split("\n").slice(5)).toEqual(template.split("\n").slice(5));
  });

  it("adds after the whole last item, past its indented and run-on lines", () => {
    const note = '## Quotes\n\n- "First words worth citing" (p. 1).\n  Reader: this one matters.\n\n  A second paragraph.\n- "Second words worth citing" (p. 2).\nruns on here.\n\nA paragraph.\n\n## Follow-up\n';
    expect(withQuoteLine(note, quote, p(9)).text).toBe(note.replace("runs on here.\n", `runs on here.\n- "${quote}" (p. 9).\n`));
    const nested = '## Quotes\n\n- "Words worth citing here" (p. 1).\n  - Reader: why.\n';
    expect(withQuoteLine(nested, quote, p(9)).text).toBe(`${nested}- "${quote}" (p. 9).\n`);
  });

  it("keeps a CRLF note's line ending", () => {
    const note = '# T\r\n\r\n## Quotes\r\n\r\n- "Other words worth citing" (p. 2).\r\n\r\n## Follow-up\r\n';
    const written = withQuoteLine(note, quote, p(9)).text;
    expect(written).toBe(note.replace("(p. 2).\r\n", `(p. 2).\r\n- "${quote}" (p. 9).\r\n`));
    expect(written.replace(/\r\n/g, "")).not.toContain("\n");
    expect(withQuoteLine(written, quote, p(9)).changed).toBe(false);
    expect(withQuoteLine("# T\r\n", quote, p(9)).text).toBe(`# T\r\n\r\n## Quotes\r\n\r\n- "${quote}" (p. 9).\r\n`);
  });

  it("ignores headings and items in fenced code", () => {
    const note = '# T\n\n```md\n## Quotes\n\n- "Example quote in a fence" (p. 1).\n```\n\n## Quotes\n\n- "Real words worth citing" (p. 2).\n\n~~~\n- "Fenced inside the section" (p. 3).\n## Follow-up\n~~~\n\n## Follow-up\n';
    expect(parseQuoteLines(note)).toEqual([{ quote: "Real words worth citing", at: p(2) }]);
    expect(withQuoteLine(note, quote, p(9)).text).toBe(note.replace('(p. 2).\n', `(p. 2).\n- "${quote}" (p. 9).\n`));
    const fencedOnly = '# T\n\n```\n## Quotes\n```\n';
    expect(withQuoteLine(fencedOnly, quote, p(9)).text).toBe(`${fencedOnly}\n## Quotes\n\n- "${quote}" (p. 9).\n`);
  });

  it("reads a heading with up to three leading spaces or closing marks and keeps blank lines at the end", () => {
    expect(withQuoteLine(' ## Quotes\n\n- "Other words worth citing" (p. 2).\n', quote, p(9)).text).toBe(` ## Quotes\n\n- "Other words worth citing" (p. 2).\n- "${quote}" (p. 9).\n`);
    expect(withQuoteLine('## Quotes ##\n\n- "Other words worth citing" (p. 2).\n\n\n', quote, p(9)).text).toBe(`## Quotes ##\n\n- "Other words worth citing" (p. 2).\n- "${quote}" (p. 9).\n\n\n`);
  });

  it("adds to a note with a long run of blank lines in time that grows with the note, not its square", () => {
    for (const newline of ["\n", "\r\n"]) {
      const note = `# T${newline}${newline.repeat(80_000)}tail${newline}${newline}`;
      const start = performance.now();
      const { text } = withQuoteLine(note, quote, p(9));
      expect(performance.now() - start).toBeLessThan(1500);
      expect(text).toBe(`# T${newline}${newline.repeat(80_000)}tail${newline}${newline}## Quotes${newline}${newline}- "${quote}" (p. 9).${newline}${newline}`);
    }
  }, 60_000);

  it("drops control and format characters from the line", () => {
    expect(quoteLine("Words\u0000 with\u0001 controls\u202e and\u0007 marks", p(1))).toBe('- "Words with controls and marks" (p. 1).');
  });

  it("drops a format character inside a word and reads a tab as a space, as the match does, so a second check adds nothing", () => {
    const words = "co\u00adoperation of the a\u200bb\ufeff\u0085 group\tand\u2028the 👨\u200d👩 team";
    const note = withQuoteLine("## Quotes\n", words, p(1)).text;
    expect(note).toBe('## Quotes\n\n- "cooperation of the ab group and the 👨👩 team" (p. 1).\n');
    expect(withQuoteLine(note, words, p(1))).toEqual({ text: note, changed: false });
  });

  it("escapes emphasis marks and wraps links so markdownlint passes, and reads the line back as the page's words", async () => {
    const words = "is available on GitHub at https://github.com/GallVp/evalMRCP. Scores of * 24 * and _x_ or `y` with a\\b, mail a.b@lab.ac.uk or www.example.org/a_b now.";
    const line = quoteLine(words, p(13));
    expect(line).toBe('- "is available on GitHub at <https://github.com/GallVp/evalMRCP>. Scores of \\* 24 \\* and \\_x\\_ or \\`y\\` with a\\\\b, mail <a.b@lab.ac.uk> or www\\.example.org/a\\_b now." (p. 13).');
    const note = withQuoteLine("# T\n\n## Quotes\n\n- \"Other words worth citing\" (p. 2).\n", words, p(13)).text;
    expect(parseQuoteLines(note).at(-1)).toEqual({ quote: words, at: p(13) });
    expect(withQuoteLine(note, words, p(13)).changed).toBe(false);
    expectLintClean(note);
  });

  it("escapes the page's link, image and HTML syntax so the note never shows it live, and reads the line back as the page's words", () => {
    const words = "see ![chart one](https://tracker.example/p.png) here, [click this link](javascript:alert(1)) and <img src=//t.example/p.png> too";
    expect(quoteLine(words, p(1))).toBe('- "see !\\[chart one\\](<https://tracker.example/p.png>) here, \\[click this link\\](javascript:alert(1)) and \\<img src=//t.example/p.png\\> too" (p. 1).');
    const note = withQuoteLine("# T\n\n## Quotes\n\n- \"Other words worth citing\" (p. 2).\n", words, p(1)).text;
    expect(parseQuoteLines(note).at(-1)).toEqual({ quote: words, at: p(1) });
    expect(withQuoteLine(note, words, p(1)).changed).toBe(false);
    expectLintClean(note);
  });

  it("escapes the page's strikethrough tildes and character references so a preview shows the page's words, and reads each line back", () => {
    const pages = [
      "~~not~~ significant",
      "~x~ at ~10 ms",
      "&lt;b&gt; &amp; &#35; &#x23; &copy; R&D;",
      "Smith & Jones &copy and &;",
    ];
    expect(pages.map((words) => quoteLine(words, p(1)))).toEqual([
      '- "\\~\\~not\\~\\~ significant" (p. 1).',
      '- "\\~x\\~ at \\~10 ms" (p. 1).',
      '- "\\&lt;b\\&gt; \\&amp; \\&#35; \\&#x23; \\&copy; R\\&D;" (p. 1).',
      '- "Smith & Jones &copy and &;" (p. 1).',
    ]);
    let note = "# T\n\n## Quotes\n\n- \"Other words worth citing\" (p. 2).\n";
    for (const words of pages) note = withQuoteLine(note, words, p(1)).text;
    expect(parseQuoteLines(note).slice(1).map((line) => line.quote)).toEqual(pages);
    for (const words of pages) expect(withQuoteLine(note, words, p(1)).changed).toBe(false);
    expectLintClean(note);
  });

  it("wraps every link and email address GFM finds, in any case and after any mark, so markdownlint passes, and reads each line back as the page's words", () => {
    const pages = [
      "Recordings are shared at HTTPS://WWW.EXAMPLE.ORG/DATA for every site",
      "the mirror WWW.EXAMPLE.ORG and Https://example.org/data or Www.example.org hold copies",
      "write to help@example.c or 1https://example.org and _https://example.org or _www.example.org",
      "ask éa@lab.org, a@lab.köln.de or müller@uni-koeln.de, not a@my_lab.org",
    ];
    let note = "# T\n\n## Quotes\n\n- \"Other words worth citing\" (p. 2).\n";
    for (const words of pages) note = withQuoteLine(note, words, p(1)).text;
    expect(quoteLine(pages[0], p(1))).toBe('- "Recordings are shared at <HTTPS://WWW.EXAMPLE.ORG/DATA> for every site" (p. 1).');
    expect(quoteLine(pages[3], p(1))).toBe('- "ask é<a@lab.org>, <a@lab.k>öln.de or mü<ller@uni-koeln.de>, not a\\@my\\_lab.org" (p. 1).');
    expect(parseQuoteLines(note).slice(1).map((line) => line.quote)).toEqual(pages);
    for (const words of pages) expect(withQuoteLine(note, words, p(1)).changed).toBe(false);
    expectLintClean(note);
  });

  it("escapes the dot after www, with or without a domain, and wraps the links inside a www. address, so markdownlint passes", () => {
    const pages = [
      "see www. example.org, end www.",
      "Visit www., then x (WWW.) y",
      "see www.< here and www.> x",
      "see www.x.org/r?u=https://y.org/z now",
      "go to www.x.org,http://y.org now",
      "a www.a_b.org*foo@bar_baz.org b",
    ];
    let note = "# T\n\n## Quotes\n\n- \"Other words worth citing\" (p. 2).\n";
    for (const words of pages) note = withQuoteLine(note, words, p(1)).text;
    expect(quoteLine(pages[0], p(1))).toBe('- "see www\\. example.org, end www\\." (p. 1).');
    expect(quoteLine(pages[3], p(1))).toBe('- "see www\\.x.org/r?u=<https://y.org/z> now" (p. 1).');
    expect(quoteLine(pages[5], p(1))).toBe('- "a www\\.a\\_b.org\\*foo\\@bar\\_baz.org b" (p. 1).');
    expect(parseQuoteLines(note).slice(1).map((line) => line.quote)).toEqual(pages);
    for (const words of pages) expect(withQuoteLine(note, words, p(1)).changed).toBe(false);
    expectLintClean(note);
  });

  it("drops a lone surrogate, which UTF-8 cannot hold, so the note read back from disk still holds the line once", () => {
    const words = "the lone \ud800half and a\udc00b of a pair \u{1d400} stay out";
    const note = withQuoteLine("## Quotes\n", words, p(1)).text;
    expect(note).toBe('## Quotes\n\n- "the lone half and ab of a pair \u{1d400} stay out" (p. 1).\n');
    const disk = Buffer.from(note, "utf8").toString("utf8");
    expect(disk).toBe(note);
    expect(withQuoteLine(disk, words, p(1))).toEqual({ text: disk, changed: false });
  });

  it("wraps an address glued to the end of a wrapped one, as GFM starts a new address after its closing bracket", () => {
    const words = "mail a@b.orga+b@c.org, a@b.orga.@b.org or x@y.org_z@w.org%q@r.org now";
    const note = withQuoteLine("## Quotes\n", words, p(1)).text;
    expect(note).toBe('## Quotes\n\n- "mail <a@b.orga><+b@c.org>, <a@b.orga><.@b.org> or <x@y.org><_z@w.org><%q@r.org> now" (p. 1).\n');
    expect(parseQuoteLines(note)).toEqual([{ quote: words, at: p(1) }]);
    expect(withQuoteLine(note, words, p(1)).changed).toBe(false);
    expectLintClean(note);
  });

  it("wraps an address only as a CommonMark autolink and escapes every other at sign, so markdownlint passes, and reads each line back as the page's words", () => {
    const label = "b".repeat(63);
    const pages = [
      "mail a@b.org.-x now",
      "mail %a@-b.org now",
      `mail %a@${"b".repeat(70)}.org now`,
      "a@.a b",
      "mail a@b-.org, a@b.-x.org or a@b_c.org now",
      `mail a@${label}.org or a@${label}b.org now`,
      "ask @handle, a @ b or a@@b.org",
    ];
    expect(pages.map((words) => quoteLine(words, p(1)))).toEqual([
      '- "mail <a@b.org>.-x now" (p. 1).',
      '- "mail %a\\@-b.org now" (p. 1).',
      `- "mail %a\\@${"b".repeat(70)}.org now" (p. 1).`,
      '- "a\\@.a b" (p. 1).',
      '- "mail a\\@b-.org, a\\@b.-x.org or a\\@b\\_c.org now" (p. 1).',
      `- "mail <a@${label}.org> or a\\@${label}b.org now" (p. 1).`,
      '- "ask \\@handle, a \\@ b or a\\@\\@b.org" (p. 1).',
    ]);
    let note = "# T\n\n## Quotes\n\n- \"Other words worth citing\" (p. 2).\n";
    for (const words of pages) note = withQuoteLine(note, words, p(1)).text;
    expect(parseQuoteLines(note).slice(1).map((line) => line.quote)).toEqual(pages);
    for (const words of pages) expect(withQuoteLine(note, words, p(1)).changed).toBe(false);
    expectLintClean(note);
  });

  it("reads an address that an earlier version wrapped as no autolink, or left bare, as the page's words", () => {
    const words = "mail a@-b.org and a@my_lab.org now";
    const note = '## Quotes\n\n- "mail <a@-b.org> and a@my\\_lab.org now" (p. 1).\n';
    expect(parseQuoteLines(note)).toEqual([{ quote: words, at: p(1) }]);
    expect(withQuoteLine(note, words, p(1)).changed).toBe(false);
  });

  it("ends a link before a square bracket, so markdownlint never reads a reversed link inside it", () => {
    const words = "see https://x.org/(a)[b] and HTTPS://X.ORG/a[]=1(c)[d]https://y.org/(e) now";
    const note = withQuoteLine("## Quotes\n", words, p(1)).text;
    expect(note).toBe('## Quotes\n\n- "see <https://x.org/(a>)\\[b\\] and <HTTPS://X.ORG/a>\\[\\]=1(c)\\[d\\]<https://y.org/(e>) now" (p. 1).\n');
    expect(parseQuoteLines(note)).toEqual([{ quote: words, at: p(1) }]);
    expect(withQuoteLine(note, words, p(1)).changed).toBe(false);
    expectLintClean(note);
  });

  it("reads a <www.…> link that an earlier version wrote as its link", () => {
    const note = '## Quotes\n\n- "mirror at <www.example.org/a_b> now" (p. 1).\n';
    expect(parseQuoteLines(note)).toEqual([{ quote: "mirror at www.example.org/a_b now", at: p(1) }]);
    expect(withQuoteLine(note, "mirror at www.example.org/a_b now", p(1)).changed).toBe(false);
  });

  it("wraps a link in a long run of address characters in time that grows with the run, not its square", () => {
    const start = performance.now();
    expect(quoteLine(`${"a.".repeat(40_000)} and https://example.org`, p(1))).toMatch(/ and <https:\/\/example\.org>" \(p\. 1\)\.$/u);
    expect(performance.now() - start).toBeLessThan(1500);
  });

  it("seeds a heading markdownlint passes from any title, without trailing punctuation, links or a closing hash", async () => {
    const template = await fs.readFile(bundledTemplate, "utf8");
    const titled = (title: string) => parseLibrary(`@article{song2023eeg, title={${title}}, author={Song, Yonghao}, year={2023}}\n`).entries[0];
    const headings: [string, string][] = [
      ["Seizure detection: a review.", "# Seizure detection: a review"],
      ["Data from https://example.org/eeg for seizure detection", "# Data from <https://example.org/eeg> for seizure detection"],
      ["Notes on C \\#", "# Notes on C \\#"],
      ["Programming in C\\#", "# Programming in C\\#"],
      ["Learning F\\#", "# Learning F\\#"],
      ["C\\#.", "# C\\#"],
      ["Gene X\\#\\#", "# Gene X\\#\\#"],
      ["Title \\#\\#", "# Title \\#\\#"],
      ["x \\#\\#\\#\\#", "# x \\#\\#\\#\\#"],
      ["C\\# and F\\#", "# C# and F\\#"],
      ["Programming in C#", "# Programming in C\\#"],
      ["\\#", "# \\#"],
      ["see www. now", "# see www\\. now"],
      ["A\u202eB and C\u0007D", "# AB and CD"],
      ["Notes\nacross \u200b lines", "# Notes across lines"],
      ["Title 。", "# Title"],
      ["Title，；：！", "# Title"],
      ["*Bold* and _odd_ `code` [link] <b>tag</b> mail a@lab.org !;", "# \\*Bold\\* and \\_odd\\_ \\`code\\` \\[link\\] \\<b\\>tag\\</b\\> mail <a@lab.org>"],
      ["Seizures, \\emph{revisited}!", "# Seizures, revisited"],
      ["...", "# song2023eeg"],
    ];
    for (const [title, heading] of headings) {
      const note = withQuoteLine(seedNote(template, titled(title)), quote, p(9)).text;
      expect(note.split("\n")[0], title).toBe(heading);
      expectLintClean(note, title);
    }
  }, 30_000);

  it("seeds a heading from a title with a long run of marks in time that grows with the run, not its square", async () => {
    const template = await fs.readFile(bundledTemplate, "utf8");
    const start = performance.now();
    const heading = seedNote(template, { ...entry, fields: { ...entry.fields, title: `${". ".repeat(40_000)}x` } }).split("\n")[0];
    expect(performance.now() - start).toBeLessThan(1500);
    expect(heading).toBe(`# ${". ".repeat(40_000)}x`);
  });

  it("reads the quote lines of the fixture notes", () => {
    const first = parseQuoteLines(FIXTURE_NOTES[PAPER_A_KEY]);
    const second = parseQuoteLines(FIXTURE_NOTES[PAPER_B_KEY]);
    expect([...first, ...second].map((line) => line.at.first)).toEqual([9, 9, 1, 12]);
  });
});

describe("writeQuoteLine", () => {
  let root: string;
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "quote-notes-"));
    execFileSync("git", ["init", "-q"], { cwd: root });
    await fs.mkdir(path.join(root, path.dirname(NOTE_TEMPLATE)), { recursive: true });
    await fs.copyFile(bundledTemplate, path.join(root, NOTE_TEMPLATE));
    await acquireLock(root, { runId: "quote-run", sectionId: "burden" });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await releaseLock(root, "quote-run");
    await fs.rm(root, { recursive: true, force: true });
  });
  const context = (onWrite = vi.fn(), signal = new AbortController().signal) => ({ root, runId: "quote-run", signal, onWrite });
  const other = "# Song\n\nThe agent's own Write.\n";
  const notes = () => path.join(root, "notes/papers");
  const write = fs.writeFile;
  const read = fs.readFile;

  it("refuses when the note changes during the check, keeps the other writer's bytes and leaves no temporary file", async () => {
    const onWrite = vi.fn();
    const file = path.join(notes(), "song2023eeg.md");
    await fs.mkdir(notes(), { recursive: true });
    await fs.writeFile(file, "# Song\n\n## Quotes\n");
    vi.spyOn(fs, "writeFile").mockImplementationOnce(async (...args: Parameters<typeof fs.writeFile>) => {
      await write(...args);
      await write(file, other);
    });
    expect(await writeQuoteLine(context(onWrite), entry, quote, p(9))).toEqual({ state: "refused", path: "notes/papers/song2023eeg.md", reason: "The note changed during the check. Try again." });
    expect(await fs.readFile(file, "utf8")).toBe(other);
    expect(await fs.readdir(notes())).toEqual(["song2023eeg.md"]);
    expect(onWrite).not.toHaveBeenCalled();
  });

  it("refuses when the note appears during the check, keeps the other writer's note and leaves no temporary file", async () => {
    const onWrite = vi.fn();
    const file = path.join(notes(), "song2023eeg.md");
    let reads = 0;
    vi.spyOn(fs, "readFile").mockImplementation((async (...args: Parameters<typeof fs.readFile>) => {
      try {
        return await read(...args);
      } finally {
        if (args[0] === file && ++reads === 2) await write(file, other);
      }
    }) as typeof fs.readFile);
    expect(await writeQuoteLine(context(onWrite), entry, quote, p(9))).toEqual({ state: "refused", path: "notes/papers/song2023eeg.md", reason: "The note appeared during the check. Try again." });
    expect(reads).toBe(2);
    expect(await read(file, "utf8")).toBe(other);
    expect(await fs.readdir(notes())).toEqual(["song2023eeg.md"]);
    expect(onWrite).not.toHaveBeenCalled();
  });

  it("falls back to the bundled template when the workspace has none, and refuses a missing template or invalid key without writing", async () => {
    const onWrite = vi.fn();
    await fs.rm(path.join(root, NOTE_TEMPLATE));
    const missing = Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    const spy = vi.spyOn(fs, "readFile").mockImplementation((async (...args: Parameters<typeof fs.readFile>) => {
      if (args[0] === bundledTemplate) throw missing;
      return read(...args);
    }) as typeof fs.readFile);
    expect(await writeQuoteLine(context(onWrite), entry, quote, p(9))).toEqual({ state: "refused", path: "notes/papers/song2023eeg.md", reason: `The note template ${NOTE_TEMPLATE} is missing.` });
    spy.mockRestore();
    const invalid = parseLibrary("@article{Song-2023, title={EEG Conformer}, author={Song, Yonghao}, year={2023}}\n").entries[0];
    expect(await writeQuoteLine(context(onWrite), invalid, quote, p(9))).toEqual({ state: "refused", path: "notes/papers/Song-2023.md", reason: "The note key is invalid." });
    await expect(fs.readdir(notes())).rejects.toThrow();
    expect(onWrite).not.toHaveBeenCalled();

    // Without a workspace override, writeQuoteLine falls back to the bundled template.
    expect(await writeQuoteLine(context(onWrite), entry, quote, p(9))).toEqual({ state: "written", path: "notes/papers/song2023eeg.md", line: quoteLine(quote, p(9)), created: true });
    await fs.rm(notes(), { recursive: true, force: true });
    await fs.copyFile(bundledTemplate, path.join(root, NOTE_TEMPLATE));
  });

  it("creates the note from the template, then adds nothing for the same line", async () => {
    const onWrite = vi.fn();
    expect(await writeQuoteLine(context(onWrite), entry, quote, p(9))).toEqual({ state: "written", path: "notes/papers/song2023eeg.md", line: quoteLine(quote, p(9)), created: true });
    const text = await fs.readFile(path.join(root, "notes/papers/song2023eeg.md"), "utf8");
    expect(text).toContain("- Key: `song2023eeg`");
    expect(text).toContain(quoteLine(quote, p(9)));
    expect(await writeQuoteLine(context(onWrite), entry, quote, p(9))).toMatchObject({ state: "unchanged" });
    expect(await fs.readFile(path.join(root, "notes/papers/song2023eeg.md"), "utf8")).toBe(text);
    expect(onWrite).toHaveBeenCalledExactlyOnceWith("notes/papers/song2023eeg.md");
    expect((await fs.readdir(path.join(root, "notes/papers"))).sort()).toEqual(["song2023eeg.md"]);
  });

  it("keeps an existing note's file mode, and gives a new note the mode any new file gets, as the tracked notes have", async () => {
    const file = path.join(notes(), "song2023eeg.md");
    await fs.mkdir(notes(), { recursive: true });
    for (const mode of [0o600, 0o444, 0o664]) {
      await fs.rm(file, { force: true });
      await fs.writeFile(file, "# Song\n\n## Quotes\n");
      await fs.chmod(file, mode);
      expect(await writeQuoteLine(context(), entry, quote, p(9)), mode.toString(8)).toMatchObject({ state: "written", created: false });
      expect((await fs.stat(file)).mode & 0o777, mode.toString(8)).toBe(mode);
    }
    await fs.rm(file);
    const probe = path.join(root, "new-file.md");
    await fs.writeFile(probe, "");
    expect(await writeQuoteLine(context(), entry, quote, p(9))).toMatchObject({ state: "written", created: true });
    expect((await fs.stat(file)).mode & 0o777).toBe((await fs.stat(probe)).mode & 0o777);
  });

  it("makes the temporary file with the note's mode, never a wider one, and changes the mode of the temporary file only", async () => {
    const file = path.join(notes(), "song2023eeg.md");
    await fs.mkdir(notes(), { recursive: true });
    const probe = path.join(root, "new-file.md");
    await write(probe, "");
    const fresh = (await fs.stat(probe)).mode & 0o777;
    const made: { file: string; mode: number }[] = [];
    vi.spyOn(fs, "writeFile").mockImplementation((async (...args: Parameters<typeof fs.writeFile>) => {
      await write(...args);
      made.push({ file: String(args[0]), mode: (await fs.stat(String(args[0]))).mode & 0o777 });
    }) as typeof fs.writeFile);
    const setMode = fs.chmod;
    const chmod = vi.spyOn(fs, "chmod");
    for (const mode of [0o600, 0o444, 0o664, null]) {
      await fs.rm(file, { force: true });
      if (mode !== null) {
        await write(file, "# Song\n\n## Quotes\n");
        await setMode(file, mode);
      }
      made.length = 0;
      chmod.mockClear();
      expect(await writeQuoteLine(context(), entry, quote, p(9)), String(mode?.toString(8))).toMatchObject({ state: "written", created: mode === null });
      expect(made, String(mode?.toString(8))).toEqual([{ file: expect.stringMatching(/\/notes\/papers\/\.[0-9a-f-]{36}\.md$/u), mode: mode === null ? fresh : mode & fresh }]);
      expect(chmod.mock.calls, String(mode?.toString(8))).toEqual(mode === null ? [] : [[made[0].file, mode]]);
      expect((await fs.stat(file)).mode & 0o777, String(mode?.toString(8))).toBe(mode ?? fresh);
    }
  });

  it("refuses a symbolic link or a folder at the note path and leaves its target's mode and bytes", async () => {
    const file = path.join(notes(), "song2023eeg.md");
    await fs.mkdir(notes(), { recursive: true });
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), "quote-notes-outside-"));
    const targets: [string, unknown][] = [
      [path.join(outside, "note.md"), expect.stringMatching(/outside the repository/u)],
      [path.join(root, "notes/kept.md"), "The note path must not pass through a symbolic link."],
    ];
    for (const [target] of targets) {
      await write(target, "# Kept\n");
      await fs.chmod(target, 0o600);
    }
    const chmod = vi.spyOn(fs, "chmod");
    vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      for (const [target, reason] of targets) {
        await fs.rm(file, { force: true });
        await fs.symlink(target, file);
        expect(await writeQuoteLine(context(), entry, quote, p(9)), target).toEqual({ state: "refused", path: "notes/papers/song2023eeg.md", reason });
        expect((await fs.stat(target)).mode & 0o777, target).toBe(0o600);
        expect(await read(target, "utf8"), target).toBe("# Kept\n");
      }
      await fs.rm(file);
      await fs.mkdir(file);
      expect(await writeQuoteLine(context(), entry, quote, p(9))).toEqual({ state: "refused", path: "notes/papers/song2023eeg.md", reason: "The note could not be written." });
      expect(await fs.readdir(file)).toEqual([]);
      expect(chmod).not.toHaveBeenCalled();
      expect((await fs.readdir(notes())).sort()).toEqual(["song2023eeg.md"]);
    } finally {
      await fs.rm(outside, { recursive: true, force: true });
    }
  });

  it("refuses a note with a code fence that never closes", async () => {
    const onWrite = vi.fn();
    const file = path.join(root, "notes/papers/song2023eeg.md");
    await fs.mkdir(path.dirname(file), { recursive: true });
    const note = "# T\n\n```\nunclosed code\n";
    await fs.writeFile(file, note);
    expect(await writeQuoteLine(context(onWrite), entry, quote, p(9))).toMatchObject({ state: "refused", reason: expect.stringContaining("never closed") });
    expect(await fs.readFile(file, "utf8")).toBe(note);
    expect(onWrite).not.toHaveBeenCalled();
  });

  it("refuses after a lost lock or an abort, and through a symbolic link, without writing", async () => {
    const onWrite = vi.fn();
    const abort = new AbortController();
    abort.abort();
    expect(await writeQuoteLine(context(onWrite, abort.signal), entry, quote, p(9))).toMatchObject({ state: "refused", reason: "The agent run is no longer working." });
    await releaseLock(root, "quote-run");
    expect(await writeQuoteLine(context(onWrite), entry, quote, p(9))).toMatchObject({ state: "refused", reason: "The agent run is no longer working." });
    await acquireLock(root, { runId: "quote-run", sectionId: "burden" });
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), "quote-notes-outside-"));
    try {
      await fs.mkdir(path.join(root, "notes"), { recursive: true });
      await fs.symlink(outside, path.join(root, "notes/papers"));
      expect(await writeQuoteLine(context(onWrite), entry, quote, p(9))).toMatchObject({ state: "refused" });
      expect(await fs.readdir(outside)).toEqual([]);
    } finally {
      await fs.rm(outside, { recursive: true, force: true });
    }
    expect(onWrite).not.toHaveBeenCalled();
  });

  it("logs a failed write on the server and gives the model only the fixed reason", async () => {
    const onWrite = vi.fn();
    const failure = Object.assign(new Error(`EIO: i/o error, open '${notes()}/.x.md'`), { code: "EIO" });
    vi.spyOn(fs, "writeFile").mockRejectedValueOnce(failure);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await writeQuoteLine(context(onWrite), entry, quote, p(9));
    expect(result).toEqual({ state: "refused", path: "notes/papers/song2023eeg.md", reason: "The note could not be written." });
    expect(log).toHaveBeenCalledExactlyOnceWith("check_source could not write notes/papers/song2023eeg.md:", failure);
    expect(JSON.stringify(result)).not.toContain(root);
    expect(await fs.readdir(notes())).toEqual([]);
    expect(onWrite).not.toHaveBeenCalled();
  });

  it.each([
    ["EACCES", "The notes folder does not allow this note to be read or written."],
    ["EPERM", "The notes folder does not allow this note to be read or written."],
    ["EROFS", "The notes folder does not allow this note to be read or written."],
    ["ENOSPC", "The disk is full."],
    ["EDQUOT", "The note could not be written."],
    [undefined, "The note could not be written."],
  ])("gives the fixed reason for a write that fails with %s, without a path", async (code, reason) => {
    const onWrite = vi.fn();
    const failure = Object.assign(new Error(`${code ?? "Error"}: open '${notes()}/.x.md'`), code === undefined ? {} : { code });
    vi.spyOn(fs, "writeFile").mockRejectedValueOnce(failure);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await writeQuoteLine(context(onWrite), entry, quote, p(9));
    expect(result).toEqual({ state: "refused", path: "notes/papers/song2023eeg.md", reason });
    expect(JSON.stringify(result)).not.toContain(root);
    expect(log).toHaveBeenCalledExactlyOnceWith("check_source could not write notes/papers/song2023eeg.md:", failure);
    expect(await fs.readdir(notes())).toEqual([]);
    expect(onWrite).not.toHaveBeenCalled();
  });

  it.each([
    ["the note", "notes/papers/song2023eeg.md"],
    ["the template", NOTE_TEMPLATE],
  ])("gives the fixed reason when %s cannot be read, logs the error once and writes nothing", async (_name, rel) => {
    const onWrite = vi.fn();
    if (rel !== NOTE_TEMPLATE) {
      await fs.mkdir(notes(), { recursive: true });
      await fs.writeFile(path.join(root, rel), "# Song\n\n## Quotes\n");
    }
    const failure = Object.assign(new Error(`EACCES: permission denied, open '${path.join(root, rel)}'`), { code: "EACCES" });
    vi.spyOn(fs, "readFile").mockImplementation((async (...args: Parameters<typeof fs.readFile>) => {
      if (args[0] === path.join(root, rel)) throw failure;
      return read(...args);
    }) as typeof fs.readFile);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await writeQuoteLine(context(onWrite), entry, quote, p(9));
    expect(result).toEqual({ state: "refused", path: "notes/papers/song2023eeg.md", reason: "The notes folder does not allow this note to be read or written." });
    expect(JSON.stringify(result)).not.toContain(root);
    expect(log).toHaveBeenCalledExactlyOnceWith("check_source could not write notes/papers/song2023eeg.md:", failure);
    expect(onWrite).not.toHaveBeenCalled();
    expect(await fs.readdir(notes()).catch(() => [])).toEqual(rel === NOTE_TEMPLATE ? [] : ["song2023eeg.md"]);
  });

  it("lets a fault outside the file system calls reach the check's own catch instead of calling it a failed write", async () => {
    const onWrite = vi.fn();
    const bug = new TypeError("seedNote read a missing field");
    const broken = { ...entry, fields: Object.defineProperty({ ...entry.fields }, "title", { get: () => { throw bug; } }) };
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(writeQuoteLine(context(onWrite), broken, quote, p(9))).rejects.toBe(bug);
    expect(log).not.toHaveBeenCalled();
    await expect(fs.readdir(notes())).rejects.toThrow();
    expect(onWrite).not.toHaveBeenCalled();
  });

  it.each<[string, (abort: AbortController) => unknown]>([
    ["the run loses its lock", () => releaseLock(root, "quote-run")],
    ["the run is aborted", (abort) => abort.abort()],
  ])("refuses when %s while the note is prepared, leaving the note and no temporary file", async (_name, end) => {
    const file = path.join(notes(), "song2023eeg.md");
    for (const before of ["# Song\n\n## Quotes\n", null]) {
      await releaseLock(root, "quote-run");
      await acquireLock(root, { runId: "quote-run", sectionId: "burden" });
      await fs.rm(notes(), { recursive: true, force: true });
      await fs.mkdir(notes(), { recursive: true });
      if (before !== null) await fs.writeFile(file, before);
      const onWrite = vi.fn();
      const abort = new AbortController();
      const prepared = vi.spyOn(fs, "writeFile").mockImplementationOnce(async (...args: Parameters<typeof fs.writeFile>) => {
        await write(...args);
        await end(abort);
      });
      expect(await writeQuoteLine(context(onWrite, abort.signal), entry, quote, p(9))).toEqual({ state: "refused", path: "notes/papers/song2023eeg.md", reason: "The agent run is no longer working." });
      expect(prepared).toHaveBeenCalledOnce();
      prepared.mockRestore();
      expect(await fs.readdir(notes())).toEqual(before === null ? [] : ["song2023eeg.md"]);
      if (before !== null) expect(await read(file, "utf8")).toBe(before);
      expect(onWrite).not.toHaveBeenCalled();
    }
  });
});

// Hostile page text, one shape of mark per atom: hash runs, www. and scheme links in every case, links inside links,
// autolink and email shapes, emphasis and code marks, HTML and entities, control and format characters, look-alike
// marks, astral text and long runs.
const ATOMS = [
  "#", "##", "###", "C#", "F#", "X##", "# x", "x #", "x ##", "#x#", "a # b", "\\#", "##x", "#.", "C#.", "x ####", " # ", "\\##", "#x", "x#y", "# #",
  "www.", "WWW.", "Www.", "wWw.x.org", "WwW.", "www.x.org", "www.x.org/a_b", "www.X.ORG/A_B", "www.<", "www.>", "(www.)", "www.,", "www..", "www.-", "www._",
  "www.x.org/r?u=https://y.org/z", "www.x.org,http://y.org", "www.a_b.org*foo@bar_baz.org", "www.x.org/a@b.c", "awww.x.org", "1www.x.org", "_www.x.org",
  "*www.x.org*", "www.x.org_", "www.x.org*", "www.x.org~", "www.x.org)", "(www.x.org)", "www.x.org&amp;", "www.x.org/~a~", "www.x.org/`a`",
  "www.x.org/[a](b)", "www.x.org\\", "www.x.org\\_", "wwww.x.org", "www.www.x.org", "<www.x.org/https://y.org>",
  "https://", "HTTP://", "http://x", "https://x.org", "HTTPS://X.ORG", "hTtPs://x.org", "HtTp://www.x.org/www.y.org", "https://x.org/(a)", "https://x.org/a)",
  "https://x.org.", "https://x.org/a_b_", "https://x.org/*a*", "https://x.org/~", "https://x.org/a&amp;b", "https://x.org/&lt;", "https://x.org/\\",
  "<https://x.org>", "[t](https://x.org)", "![i](https://x.org/p.png)", "[[a](b)](c)", "[a [b](https://x.org) d](https://y.org)", "<https://x.org/<https://y.org>>",
  "https://x.org/[a](https://y.org)", "[https://x.org](https://y.org)", "[a@b.org](mailto:a@b.org)", "[click here](https://x.org)", "[here](x)",
  "https://a.org/https://b.org", "https://x.org,https://y.org", "https://x.org/a@b.org", "ahttps://x.org", "1https://x.org",
  "ftp://x.org", "mailto:a@b.org", "MAILTO:A@B.ORG", "xmpp:a@b.org/r", "javascript:alert(1)", "data:text/html,x", "https://-", "http://localhost:3000/a",
  "<http://x>", "<a@b>", "<foo:bar>", "<HTTPS://X.ORG>", "<mailto:a@b.org>",
  "a@b.org", "A@B.ORG", "a@B.Org", "a.b@lab.ac.uk", "a@b", "a@b.c", "a@b.c1", "a@-b.org", "a@b-.org", "a_b@c.org", "a@b_c.org", "a+b@c.org", "a@b.org.",
  "@b.org", "a@", "a@@b.org", "a@b..org", "é@b.org", "a@b.köln.de", `${"a".repeat(70)}@b.org`, `a@${"b".repeat(70)}.org`, "a@b.org_",
  "a@b.org-", "a@b.org/x", "<a@b.org>", "a.@b.org", ".a@b.org", "a@b.org@c.org",
  "a@b.org.-x", "%a@-b.org", `%a@${"b".repeat(70)}.org`, "a@.a", "a@b.-x.org", "a@b_.org", `a@${"b".repeat(63)}.org`, `a@${"b".repeat(64)}.org`,
  "@handle", "a @ b",
  "*", "**", "*a*", "**a**", "_a_", "__a__", "* a *", "`", "``a``", "` a `", "~a~", "~~a~~", "a*b*c", "\\*", "\\", "a\\", "\\\\",
  "***", "___", "* * *", "- - -", "+ a", "1. a", "> a", "|a|b|", "a|b", "=", "==", "--", "~~~", "```", "$x$", "$$",
  "<b>", "</b>", "<b>x</b>", "<!-- x -->", "<?x?>", "<![CDATA[x]]>", "<a href=x>", "&amp;", "&AMP;", "&lt;", "&#35;", "&#x23;", "&#X23;", "&#x1F600;",
  "&ouml;", "&nbsp;", "&copy", "& ", "&;", "&#0;", "<", ">", "<>", "<<>>", "<www.x.org>",
  "[a]", "[a](b)", "[a][b]", "[a]: b", "[^1]", "![a]", "[]", "()", "(a)[b]", "[ a ](b)", "[a]( b )", "{a}", "]", "[", "\\[a\\]",
  "\u0000", "\u0007", "\u001b", "\u007f", "\u0080", "\u0085", "\u009f", "\u200b", "\u200c", "\u200d", "\u200e", "\u200f",
  "\u2028", "\u2029", "\ufeff", "\u202e", "\u00ad", "\t", "\r", "\n", "\r\n", "\u00a0", "\u3000", "a\u200bb", "#\u200b#", "www\u200b.x.org",
  "\uff03", "\uff0a", "\uff3f", "\uff40", "\uff1c", "\uff1e", "\uff3b", "\uff3d", "\u2217", "«»", "\u3002", "\uff0c", "\uff01", "x \u3002",
  "\u{1d400}", "\u{1d7ce}", "\u{1f9e0}", "\u{1f468}\u200d\u{1f469}", "\u{20000}", "\u{1f1ec}\u{1f1e7}", "e\u0301", "\u{1d400}#", "\u2764\ufe0f",
  "\u{1f3f4}\u{e0067}\u{e0062}\u{e007f}", "\ue000", "\u0378", "\ud800", "a\udc00b", "\udbff\ud800",
  "#".repeat(300), "*".repeat(300), "_".repeat(301), "`".repeat(200), "[".repeat(200), "]".repeat(200), "(".repeat(200), ")".repeat(200),
  "www.".repeat(100), "a.".repeat(1000), "&amp;".repeat(100), "\\".repeat(201), "<".repeat(200), "x@".repeat(100), "@".repeat(200),
  "https://".repeat(50), "a@b.".repeat(100), "!".repeat(200), "\u3002".repeat(200), "\u200b".repeat(200), "\u{1f9e0}".repeat(150),
  "e\u0301".repeat(150), "#x".repeat(150), "www.x.org/".repeat(30),
];

// Each atom alone, in running text, glued to letters, hashes and marks, inside quote marks and inside or next to a link
// or an email address, then glued to and spaced from others picked by fixed strides, so every run builds the same cases.
// Each case is the title, the quote and, without its white space, the end of the DOI.
const pick = (index: number, stride: number, offset: number) => ATOMS[(index * stride + offset) % ATOMS.length];
const CASES = [
  ...ATOMS.flatMap((atom) => [atom, `see ${atom} now`, `x${atom}y`, `${atom}.`, `(${atom})`, `*${atom}*`, `${atom} #`, `${atom}#`, `#${atom}`, `"${atom}"`, `Title ${atom}`]),
  ...ATOMS.flatMap((atom) => [`https://x.org/${atom}`, `HTTP://x.org/a${atom}b`, `www.x.org/${atom}`, `${atom}a@b.org`, `a@b.org${atom}`]),
  ...ATOMS.flatMap((atom, index) => [`${atom}${pick(index, 7, 3)}`, `${pick(index, 11, 5)} ${atom} ${pick(index, 13, 1)}`, `${pick(index, 17, 2)}${atom}${pick(index, 19, 4)}`]),
];

describe("generated hostile quotes, titles and DOIs", () => {
  it(`writes ${CASES.length} notes markdownlint passes, with every angle-bracket wrap an autolink, and reads each quote back from disk as the page's words`, async () => {
    const template = await fs.readFile(bundledTemplate, "utf8");
    const dir = mkdtempSync(path.join(os.tmpdir(), "quote-lint-generated-"));
    try {
      CASES.forEach((words, index) => {
        const note = withQuoteLine(seedNote(template, { ...entry, fields: { ...entry.fields, title: words, doi: `10.1234/${words.replace(/\s/gu, "")}` } }), words, p(1)).text;
        writeFileSync(path.join(dir, `case-${index}.md`), note);
      });
      const notes = CASES.map((_, index) => readFileSync(path.join(dir, `case-${index}.md`), "utf8"));
      // The page's words on one line: white space controls read as a space, other control and format characters and lone surrogates dropped.
      const misread = CASES.flatMap((words, index) => {
        const read = parseQuoteLines(notes[index]);
        const want = quoteDisplay(words.replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, (char) => (/[\t\n\v\f\r]/u.test(char) ? " " : "")));
        return read.length === 1 && read[0].quote === want && !withQuoteLine(notes[index], words, p(1)).changed ? [] : [{ index, words, read }];
      });
      expect(misread.slice(0, 40)).toEqual([]);
      // CommonMark's autolink forms: an absolute URI without an ASCII control, a space or an angle bracket, or an address whose
      // domain labels are 1 to 63 letters, digits and inner hyphens. Other text in angle brackets shows its brackets, and GFM
      // links an address inside it.
      const label = "[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?";
      const email = new RegExp(String.raw`^[A-Za-z0-9.!#$%&'*+/=?^_\x60{|}~-]+@${label}(?:\.${label})*$`, "u");
      const autolink = (text: string) => (/^[A-Za-z][A-Za-z0-9+.-]{1,31}:/u.test(text)
        ? [...text].every((char) => char > " " && char !== "\u007f" && char !== "<" && char !== ">")
        : email.test(text));
      const unlinked = notes.flatMap((note, index) => [...note.matchAll(/(?<=(?:^|[^\\])(?:\\\\)*)<([^<>]*)>/gu)]
        .filter(([, text]) => !autolink(text)).map(([wrap]) => ({ words: CASES[index], wrap })));
      expect(unlinked.slice(0, 40)).toEqual([]);
      if (!hasMarkdownlint && !requireLintTools) return;
      let report = "";
      try {
        execFileSync(markdownlintBin, ["*.md", "--config", markdownlintConfig], { cwd: dir, stdio: "pipe", maxBuffer: 64 * 1024 * 1024 });
      } catch (error) {
        report = String((error as { stderr?: Buffer }).stderr ?? error);
      }
      const failed = [...report.matchAll(/^case-(\d+)\.md:(\d+)(?::\d+)? (\S+)/gmu)].map(([, index, line, rule]) => ({ rule, words: CASES[Number(index)], line: notes[Number(index)].split("\n")[Number(line) - 1] }));
      expect(failed.slice(0, 40), report.slice(0, 4000)).toEqual([]);
      expect(report).toBe("");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});
