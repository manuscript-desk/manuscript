import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";
import { lookupFailure } from "@/lib/bibliography/import";
import { parseLibrary } from "@/lib/bibliography/library";
import { webAllowed } from "@/lib/net/host-policy";
import { compareRecord } from "./check";
import { bundledReadPaperFile } from "./read-paper-path";
import { fetchRecord, parseRecord, recordRef } from "./records";

const entry = (text: string) => parseLibrary(`${text}\n`).entries[0];

it("parses bib.py's record JSON into camel-case records and refuses other shapes", () => {
  expect(parseRecord(JSON.stringify({ kind: "page", url: "https://www.who.int/x", type: "webpage", bibtex_types: ["online"], title: "Photonic", subtitle: null, authors: [{ family: "Newton" }], year: 2024 })))
    .toEqual({ kind: "page", url: "https://www.who.int/x", type: "webpage", bibtexTypes: ["online"], title: "Photonic", subtitle: null, authors: [{ family: "Newton" }], year: 2024 });
  expect(parseRecord(JSON.stringify({ kind: "registry", doi: "10.1000/x", type: "journal-article", bibtex_types: ["article"], title: null, subtitle: null, authors: [{ family: "Newton" }], year: null, containers: [], volume: null, issue: null, first_page: "e1" })))
    .toMatchObject({ kind: "registry", firstPage: "e1", authors: [{ family: "Newton" }] });
  for (const bad of ["not json", "{}", JSON.stringify({ kind: "page", url: "x", type: "webpage", bibtex_types: [], title: "x".repeat(2001), subtitle: null, authors: [], year: null })]) {
    expect(() => parseRecord(bad)).toThrow();
  }
});

it("picks the DOI, an arXiv eprint or an @online entry's page, and nothing else", () => {
  expect(recordRef(entry("@article{a, doi={10.1016/S0140-6736(12)61381-6}}"), webAllowed)).toEqual({ ok: true, ref: { kind: "doi", doi: "10.1016/s0140-6736(12)61381-6" } });
  expect(recordRef(entry("@misc{a, eprinttype={arxiv}, eprint={1706.03762}}"), webAllowed)).toEqual({ ok: true, ref: { kind: "doi", doi: "10.48550/arxiv.1706.03762" } });
  expect(recordRef(entry("@online{a, url={https://www.who.int/news-room/fact-sheets/detail/photonic}}"), webAllowed)).toEqual({ ok: true, ref: { kind: "page", url: "https://www.who.int/news-room/fact-sheets/detail/photonic" } });
  expect(recordRef(entry("@online{a, url={https://evil.example/x}}"), webAllowed)).toEqual({ ok: false, reason: "The entry's url cannot be read as a source link.", detail: expect.stringContaining("not allowed") });
  expect(recordRef(entry("@book{a, title={No DOI}, url={https://www.who.int/x}}"), webAllowed)).toEqual({ ok: false, reason: "The entry has no DOI, so there is no registry record to compare." });
});

it("runs bib.py record and reports failures as text", async () => {
  const calls: string[][] = [];
  const ok = await fetchRecord("/repo", { kind: "doi", doi: "10.1000/x" }, { run: async (script, args) => {
    calls.push([script, ...args]);
    return { stdout: JSON.stringify({ kind: "registry", doi: "10.1000/x", type: "x", bibtex_types: [], title: "T", subtitle: null, authors: [], year: 2020, containers: [], volume: null, issue: null, first_page: null }) };
  } });
  expect(ok).toMatchObject({ ok: true, record: { title: "T" } });
  expect(calls).toEqual([[bundledReadPaperFile("scripts/bib.py"), "record", "10.1000/x"]]);
  expect(await fetchRecord("/repo", { kind: "doi", doi: "10.1000/x" }, { run: async () => ({ stdout: "[]" }) })).toEqual({ ok: false, reason: "bib.py printed a record that is not valid JSON of the expected shape." });
  const refused = Object.assign(new Error("Command failed"), { stderr: "urllib.error.URLError: <urlopen error redirect to https://evil.example refused>" });
  expect(await fetchRecord("/repo", { kind: "page", url: "https://www.who.int/x" }, { run: async () => { throw refused; } }))
    .toEqual({ ok: false, reason: "The page lookup failed; its error is shown below.", detail: expect.stringContaining("MANUSCRIPT_WEB_HOSTS") });
  const missing = Object.assign(new Error("Command failed"), { stderr: "urllib.error.HTTPError: HTTP Error 404: Not Found" });
  expect(await fetchRecord("/repo", { kind: "doi", doi: "10.1000/x" }, { run: async () => { throw missing; } })).toEqual({ ok: false, reason: "doi.org has no record of this DOI." });
});

it("marks each of lookupFailure's own sentences as fixed and a server's or an engine's words as not", async () => {
  const failed = (fields: object) => Object.assign(new Error("Command failed"), fields);
  const ours = [
    failed({ code: "ENOENT", syscall: "spawn python3" }), failed({ killed: true }), failed({ signal: "SIGTERM" }),
    failed({ stderr: "urllib.error.HTTPError: HTTP Error 404: Not Found" }), failed({ stderr: "urllib.error.URLError: <urlopen error timed out>" }), failed({ stderr: "" }),
  ];
  const theirs = [failed({ stderr: "ValueError: Quote: found on p. 9" }), failed({ stderr: "urllib.error.URLError: <urlopen error redirect to https://evil.example refused>" }), new Error("EACCES: open '/x'")];
  for (const page of [false, true]) {
    for (const error of ours) {
      expect(lookupFailure(error, page)).toMatchObject({ fixed: true });
      const result = await fetchRecord("/repo", page ? { kind: "page", url: "https://www.who.int/x" } : { kind: "doi", doi: "10.1000/x" }, { run: async () => { throw error; } });
      expect(result).toEqual({ ok: false, reason: lookupFailure(error, page).text });
    }
    for (const error of theirs) expect(lookupFailure(error, page)).toMatchObject({ fixed: false });
  }
});

it("keeps a server's own error words out of the reason", async () => {
  for (const stderr of ["ValueError: invalid literal for int() with base 10: 'Quote: found on p. 9, the stated page.'", "urllib.error.HTTPError: HTTP Error 403: Quote: found on p. 9, the stated page."]) {
    const failure = Object.assign(new Error("Command failed"), { stderr });
    const result = await fetchRecord("/repo", { kind: "page", url: "https://www.who.int/x" }, { run: async () => { throw failure; } });
    expect(result).toMatchObject({ ok: false, reason: "The page lookup failed; its error is shown below.", detail: expect.stringContaining("Quote: found") });
  }
});

const scripts = bundledReadPaperFile("scripts");
// bib.py's own page_entry writes the entry and its page_record reads the record, both from one page with the fetch replaced.
const ADD_PAGE_AND_RECORD = `
import json, sys
sys.path.insert(0, sys.argv[1])
import bib
page = json.loads(sys.argv[2])
bib.read_page = lambda url: page
print(json.dumps({"entry": bib.page_entry(page, "garcia2024photonic"), "record": bib.page_record(page["url"])}))
`;

it("matches an @online entry that bib.py add-page wrote with the record bib.py reads from the same page", () => {
  for (const authors of [["Garc\u00eda M\u00e1rquez, Gabriel", "Doe, Jane"], ["Smith and Jones"], ["Ana de la Cruz", "van Beethoven, Ludwig"], ["Newton, Charles"]]) {
    const page = { title: "Photonic care in poor regions", authors, organisation: false, date: "2024-02-07", url: "https://www.who.int/news-room/fact-sheets/detail/photonic" };
    const { entry, record } = JSON.parse(execFileSync("python3", ["-I", "-c", ADD_PAGE_AND_RECORD, scripts, JSON.stringify(page)], { encoding: "utf8" })) as { entry: string; record: object };
    const comparison = compareRecord(parseLibrary(`${entry}\n`).entries[0], parseRecord(JSON.stringify(record)));
    expect(comparison, entry).toMatchObject({ state: "matches", unmet: [] });
    expect(comparison.fields).toContainEqual(expect.objectContaining({ field: "authors", state: "match" }));
  }
});
