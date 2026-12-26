// @vitest-environment jsdom
import "@/test/dom";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Bibliography, Entry, Numbering } from "@/lib/bibliography/types";
import type { SourceText, BuildId } from "@/lib/latex/types";
import { citeKey, CITE_MIME } from "@/lib/bibliography/cites";
import { latexToText } from "@/lib/thesis/latex";

const state = vi.hoisted(() => ({ refresh: vi.fn(), toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn() }) }));
vi.mock("next/navigation", () => ({ useRouter: () => state }));
vi.mock("sonner", () => ({ toast: state.toast }));
import { BibliographyProvider } from "./provider";
import { NumberingStatus, ReferencesPanel } from "./references-panel";

const key = citeKey("song2023eeg")!;
const source = { path: "thesis/main.tex", text: "First finding.\nSecond finding.\n", version: "v1", editable: true } as SourceText;
const entry: Entry = { key, type: "article", line: 1, label: "Song et al. 2023", title: "EEG Conformer", container: null, year: "2023", doi: "10.1109/tnsre.2022.3230250", paper: true, notes: true, use: { kind: "unused" }, evidence: null };
const model: Bibliography = { revision: "a".repeat(64) as Bibliography["revision"], agentWorking: false, numbering: { state: "current", build: "1760000000000-1" as BuildId }, entries: [entry], sites: [], problems: [], versions: { [source.path]: source.version }, pdfInputs: [] };
const unit = { title: "Background", file: source.path, items: [], prose: [{ line: 1, endLine: 2, text: "First finding. Second finding.", words: 4 }], children: [] };
let posts: unknown[];

beforeEach(() => {
  posts = [];
  state.refresh.mockClear();
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === "POST") { posts.push(JSON.parse(String(init.body))); return Response.json({ status: "written", key, undo: "e4fca602-c3b7-43ee-af78-36644141815c" }); }
    return Response.json(model);
  }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });

function panel() {
  return render(<BibliographyProvider unit={unit} sources={[source]} root="/repo" sectionVisible onSection={() => {}} onReferences={() => {}} onSource={() => {}}><ReferencesPanel /></BibliographyProvider>);
}

it("filters labelled rows and supplies both private and native editor drag data", async () => {
  panel();
  const row = await screen.findByRole("listitem", { name: /^Song/ });
  const data = new Map<string, string>();
  fireEvent.dragStart(row, { dataTransfer: { setData: (type: string, value: string) => data.set(type, value) } });
  expect(data.get(CITE_MIME)).toBe("song2023eeg");
  expect(data.get("text/plain")).toBe("\\cite{song2023eeg}");
  fireEvent.change(screen.getByRole("textbox", { name: "Filter references" }), { target: { value: "unmatched" } });
  expect(screen.queryByRole("listitem", { name: /^Song/ })).toBeNull();
  expect(screen.getByText("No references match.")).toBeTruthy();
});

it("finds a title with raised or lowered characters by their plain form", async () => {
  vi.mocked(fetch).mockImplementation(async () => Response.json({ ...model, entries: [{ ...entry, title: latexToText("CO\\textsubscript{2} and R\\textsuperscript{2} in EEG") }] }));
  panel();
  const name = "Song et al. 2023, CO₂ and R² in EEG";
  expect(await screen.findByRole("listitem", { name })).toBeTruthy();
  for (const value of ["co2", "R2 in", "CO₂", "r²"]) {
    fireEvent.change(screen.getByRole("textbox", { name: "Filter references" }), { target: { value } });
    expect(screen.getByRole("listitem", { name })).toBeTruthy();
  }
  fireEvent.change(screen.getByRole("textbox", { name: "Filter references" }), { target: { value: "co3" } });
  expect(screen.queryByRole("listitem", { name })).toBeNull();
});

it("sends the picker intent from the keyboard and returns focus to More", async () => {
  panel();
  const more = await screen.findByRole("button", { name: "More for Song et al. 2023" });
  more.focus();
  fireEvent.click(more);
  fireEvent.click(await screen.findByRole("menuitem", { name: "Cite in a sentence…" }));
  const input = await screen.findByRole("combobox", { name: "Sentence" });
  await screen.findByRole("option", { name: "First finding." });
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(posts).toEqual([{ type: "cite", key, at: { path: source.path, line: 1, text: "First finding." } }]));
  await waitFor(() => expect(document.activeElement).toBe(more));
});

it("finds a sentence with raised or lowered characters by its plain form in the picker", async () => {
  const raised = { ...source, text: "Blood CO\\textsubscript{2} rose.\nSecond finding.\n" } as SourceText;
  const block = { ...unit, prose: [{ line: 1, endLine: 2, text: latexToText("Blood CO\\textsubscript{2} rose. Second finding."), words: 5 }] };
  render(<BibliographyProvider unit={block} sources={[raised]} root="/repo" sectionVisible onSection={() => {}} onReferences={() => {}} onSource={() => {}}><ReferencesPanel /></BibliographyProvider>);
  fireEvent.click(await screen.findByRole("button", { name: "More for Song et al. 2023" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Cite in a sentence…" }));
  const input = await screen.findByRole("combobox", { name: "Sentence" });
  expect(await screen.findByRole("option", { name: "Blood CO₂ rose." })).toBeTruthy();
  for (const value of ["co2 rose", "CO₂"]) {
    fireEvent.change(input, { target: { value } });
    expect(await screen.findByRole("option", { name: "Blood CO₂ rose." })).toBeTruthy();
    expect(screen.queryByRole("option", { name: "Second finding." })).toBeNull();
  }
});

it("opens the same add dialog for a browser link and sends its input without bibliography text", async () => {
  panel();
  await screen.findByRole("listitem", { name: /^Song/ });
  const link = "https://arxiv.org/abs/2301.12345";
  fireEvent.drop(screen.getByLabelText("References panel"), { dataTransfer: { types: ["text/uri-list"], getData: () => link } });
  expect((await screen.findByRole("textbox", { name: "DOI or doi.org link" }) as HTMLInputElement).value).toBe(link);
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  await waitFor(() => expect(posts).toEqual([{ type: "add", doi: link }]));
});

it("keeps each font warning of an added source on screen until the author closes it", async () => {
  const warning = "the thesis fonts cannot set U+4E2D in the title field, so make pdf will stop until the author changes the font setup or the entry";
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => init?.method === "POST"
    ? Response.json({ status: "written", key, undo: "e4fca602-c3b7-43ee-af78-36644141815c", warnings: [warning] })
    : Response.json(model)));
  panel();
  await screen.findByRole("listitem", { name: /^Song/ });
  fireEvent.drop(screen.getByLabelText("References panel"), { dataTransfer: { types: ["text/uri-list"], getData: () => "https://doi.org/10.1109/tnsre.2022.3230250" } });
  fireEvent.click(await screen.findByRole("button", { name: "Add" }));
  await waitFor(() => expect(state.toast.warning).toHaveBeenCalledWith(`Song et al. 2023: ${warning}.`, { duration: Infinity, closeButton: true }));
  expect(state.toast.warning).toHaveBeenCalledTimes(1);
});

it.each<[Numbering, string]>([
  [{ state: "current", build: "1760000000000-1" as BuildId }, ""],
  [{ state: "none" }, "Numbers appear after the first build."],
  [{ state: "behind", build: "1760000000000-1" as BuildId }, "Renumbering…"],
  [{ state: "failed", build: "1760000000000-1" as BuildId }, "The last build failed."],
])("shows a quiet status for %j", (numbering, text) => {
  render(<NumberingStatus numbering={numbering} agentWorking={false} onSource={() => {}} />);
  expect(screen.getByRole("status").textContent).toContain(text);
  if (!text) expect(screen.getByRole("status").textContent).toBe("");
});

it("explains the agent hold instead of the build status", () => {
  render(<NumberingStatus numbering={{ state: "none" }} agentWorking onSource={() => {}} />);
  expect(screen.getByRole("status").textContent).toBe("The agent is working. You can cite when it finishes.");
});

it("polls revisions rather than downloading the whole ledger unchanged", async () => {
  vi.useFakeTimers();
  vi.mocked(fetch).mockResolvedValueOnce(Response.json(model)).mockResolvedValue(Response.json({ unchanged: model.revision }));
  panel();
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(vi.mocked(fetch).mock.calls[0][0]).toBe("/api/bibliography");
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect(vi.mocked(fetch).mock.calls[1][0]).toBe(`/api/bibliography?known=${model.revision}`);
  expect(screen.getByRole("listitem", { name: /^Song/ })).toBeTruthy();
});

it("polls every second while behind and every ten seconds when hidden", async () => {
  vi.useFakeTimers();
  vi.mocked(fetch).mockResolvedValue(Response.json({ ...model, numbering: { state: "behind", build: "1760000000000-1" } }));
  panel();
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2);
  vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(vi.mocked(fetch)).toHaveBeenCalledTimes(3);
  await act(async () => { await vi.advanceTimersByTimeAsync(9999); });
  expect(vi.mocked(fetch)).toHaveBeenCalledTimes(3);
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(vi.mocked(fetch)).toHaveBeenCalledTimes(4);
});

it("refreshes the Section snapshot when its source version changes", async () => {
  vi.mocked(fetch).mockResolvedValue(Response.json({ ...model, versions: { [source.path]: "v2" } }));
  panel();
  await waitFor(() => expect(state.refresh).toHaveBeenCalled());
});

it("clears a read error as soon as a poll succeeds again, even when nothing changed", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", vi.fn()
    .mockResolvedValueOnce(Response.json(model))
    .mockRejectedValueOnce(new TypeError("fetch failed"))
    .mockImplementation(async () => Response.json({ unchanged: model.revision })));
  panel();
  const status = () => screen.getAllByRole("status").map((node) => node.textContent).join("|");
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(status()).not.toContain("Could not read");
});

it("keeps the keyboard focus on More when a cited source moves to another group", async () => {
  let current = model;
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      current = { ...model, revision: "c".repeat(64) as Bibliography["revision"], entries: [{ ...entry, use: { kind: "waiting" } }], versions: { [source.path]: "v2" as SourceText["version"] } };
      return Response.json({ status: "written", key, undo: "e4fca602-c3b7-43ee-af78-36644141815c" });
    }
    return Response.json(current);
  }));
  const view = (text: string, version: string) => <BibliographyProvider unit={unit} sources={[{ ...source, text, version: version as SourceText["version"] }]} root="/repo" sectionVisible onSection={() => {}} onReferences={() => {}} onSource={() => {}}><ReferencesPanel /></BibliographyProvider>;
  const { rerender } = render(view(source.text, "v1"));
  const more = await screen.findByRole("button", { name: "More for Song et al. 2023" });
  more.focus();
  fireEvent.click(more);
  fireEvent.click(await screen.findByRole("menuitem", { name: "Cite in a sentence…" }));
  const input = await screen.findByRole("combobox", { name: "Sentence" });
  await screen.findByRole("option", { name: "First finding." });
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(document.activeElement).toBe(more));
  rerender(view("First finding~\\cite{song2023eeg}.\nSecond finding.\n", "v2"));
  await screen.findByRole("heading", { name: "Waiting for the next build" });
  await waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("More for Song et al. 2023"));
});

it("does not pull focus back to a row that returns after the author moved on", async () => {
  let current: Bibliography = model;
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(current)));
  const view = (version: string) => <BibliographyProvider unit={unit} sources={[{ ...source, version: version as SourceText["version"] }]} root="/repo" sectionVisible onSection={() => {}} onReferences={() => {}} onSource={() => {}}><ReferencesPanel /></BibliographyProvider>;
  const { rerender } = render(view("v1"));
  (await screen.findByRole("button", { name: "More for Song et al. 2023" })).focus();
  current = { ...model, revision: "d".repeat(64) as Bibliography["revision"], entries: [] };
  rerender(view("v2"));
  await waitFor(() => expect(screen.queryByRole("button", { name: "More for Song et al. 2023" })).toBeNull());
  const filter = screen.getByRole("textbox", { name: "Filter references" });
  filter.focus();
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
  current = { ...model, revision: "e".repeat(64) as Bibliography["revision"] };
  rerender(view("v3"));
  await screen.findByRole("button", { name: "More for Song et al. 2023" });
  expect(document.activeElement).toBe(filter);
});

const PENDING = "The check runs in the background, and this row shows its result when it ends.";

it("shows each part's evidence state in the row and lists the quotes not found when expanded", async () => {
  const evidence: Entry["evidence"] = {
    record: { state: "differs", source: "doi.org", readAt: "2026-11-26T10:00:00.000Z", fields: ["year", "firstPage"] },
    pdf: { state: "same-paper" },
    quotes: { state: "checked", found: 1, notFound: [{ quote: "Conformer is a heavyweight solution for EEG decoding without pre-training.", at: { first: 9, last: 9 }, state: "not-found" }] },
  };
  const quiet: Entry = { ...entry, key: citeKey("plain2020")!, label: "Plain 2020", title: "Nothing saved", paper: false, notes: false, evidence: null };
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...model, entries: [{ ...entry, evidence }, quiet] })));
  panel();
  const summary = await screen.findByRole("list", { name: "Evidence for Song et al. 2023" });
  expect(within(summary).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Record: differs in year, first page", "PDF: same paper", "Quotes: 1 found, 1 not found"]);
  expect(screen.queryByRole("list", { name: "Evidence for Plain 2020" })).toBeNull();
  expect(screen.queryByRole("list", { name: "Quotes not found for Song et al. 2023" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /^Song et al\. 2023/ }));
  const misses = await screen.findByRole("list", { name: "Quotes not found for Song et al. 2023" });
  expect(misses.textContent).toBe("“Conformer is a heavyweight solution for EEG decoding without pre-training.” (p. 9): not found on p. 9 or any other page");
  expect(screen.getByText(/Record differs from the doi\.org record in year, first page, read 26 Nov 2026\./)).toBeTruthy();
  expect(screen.queryByText(PENDING)).toBeNull();
});

it("says a quote line is too long or too short instead of not found", async () => {
  const long = `Conformer is a lightweight solution ${"for EEG decoding ".repeat(60)}`.trim();
  expect(long.length).toBeGreaterThan(1000);
  const evidence: Entry["evidence"] = {
    record: { state: "not-checked" },
    pdf: { state: "same-paper" },
    quotes: { state: "checked", found: 0, notFound: [
      { quote: long, at: { first: 2, last: 2 }, state: "too-long" },
      { quote: "Decoding EEG", at: { first: 1, last: 1 }, state: "too-short" },
    ] },
  };
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...model, entries: [{ ...entry, evidence }] })));
  panel();
  fireEvent.click(await screen.findByRole("button", { name: /^Song et al\. 2023/ }));
  const misses = await screen.findByRole("list", { name: "Quotes not found for Song et al. 2023" });
  expect(within(misses).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
    `“${long}” (p. 2): longer than the 1,000 characters a quote may have`,
    "“Decoding EEG” (p. 1): too short to count as evidence",
  ]);
});

it.each([
  ["the PDF", { state: "not-checked" }, { state: "none" }, ["Record: not checked", "PDF: not checked", "Quotes: none"]],
  ["the quotes", { state: "same-paper" }, { state: "not-checked", lines: 2, reason: "pending" }, ["Record: not checked", "PDF: same paper", "Quotes: 2 not checked"]],
] as const)("shows %s as not checked before its check finishes, and says the check runs", async (_part, pdf, quotes, parts) => {
  const evidence: Entry["evidence"] = { record: { state: "not-checked" }, pdf, quotes };
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...model, entries: [{ ...entry, evidence }] })));
  panel();
  const summary = await screen.findByRole("list", { name: "Evidence for Song et al. 2023" });
  expect(within(summary).getAllByRole("listitem").map((item) => item.textContent)).toEqual(parts);
  fireEvent.click(screen.getByRole("button", { name: /^Song et al\. 2023/ }));
  expect(await screen.findByText(PENDING)).toBeTruthy();
});

it("says why a PDF cannot be matched to an entry that names no author", async () => {
  const evidence: Entry["evidence"] = { record: { state: "not-checked" }, pdf: { state: "no-author" }, quotes: { state: "not-checked", lines: 1, reason: "pdf" } };
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...model, entries: [{ ...entry, evidence }] })));
  panel();
  const summary = await screen.findByRole("list", { name: "Evidence for Song et al. 2023" });
  expect(within(summary).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Record: not checked", "PDF: entry has no author", "Quotes: 1 not checked"]);
  fireEvent.click(screen.getByRole("button", { name: /^Song et al\. 2023/ }));
  expect(await screen.findByText("The entry names no author, editor or organisation, so the PDF cannot be matched to it.")).toBeTruthy();
});

const REASONS = [
  ["store", "Nothing is checked or saved because the workspace evidence folder is unavailable."],
  ["failed", "The check could not finish, so it runs again in a few minutes."],
] as const;

it.each(REASONS)("says why a part is not checked when the reason is %s", async (reason, text) => {
  const evidence: Entry["evidence"] = { record: { state: "not-checked" }, pdf: { state: "not-checked", reason }, quotes: { state: "not-checked", lines: 1, reason } };
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...model, entries: [{ ...entry, evidence }] })));
  panel();
  const summary = await screen.findByRole("list", { name: "Evidence for Song et al. 2023" });
  expect(within(summary).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Record: not checked", "PDF: not checked", "Quotes: 1 not checked"]);
  fireEvent.click(screen.getByRole("button", { name: /^Song et al\. 2023/ }));
  expect(await screen.findByText(text)).toBeTruthy();
});

it.each(REASONS)("says why the PDF of a note with no quote lines is not checked when the reason is %s", async (reason, text) => {
  const evidence: Entry["evidence"] = { record: { state: "not-checked" }, pdf: { state: "not-checked", reason }, quotes: { state: "none" } };
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...model, entries: [{ ...entry, evidence }] })));
  panel();
  const summary = await screen.findByRole("list", { name: "Evidence for Song et al. 2023" });
  expect(within(summary).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Record: not checked", "PDF: not checked", "Quotes: none"]);
  fireEvent.click(screen.getByRole("button", { name: /^Song et al\. 2023/ }));
  expect(await screen.findByText(text)).toBeTruthy();
});

it("names a quote check that could not finish while the PDF result stays", async () => {
  const evidence: Entry["evidence"] = { record: { state: "not-checked" }, pdf: { state: "same-paper" }, quotes: { state: "not-checked", lines: 2, reason: "failed" } };
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...model, entries: [{ ...entry, evidence }] })));
  panel();
  fireEvent.click(await screen.findByRole("button", { name: /^Song et al\. 2023/ }));
  expect(await screen.findByText("The check could not finish, so it runs again in a few minutes.")).toBeTruthy();
});

it("says why a note is not read instead of showing no quotes", async () => {
  const evidence: Entry["evidence"] = { record: { state: "not-checked" }, pdf: { state: "same-paper" }, quotes: { state: "not-checked", lines: null, reason: "note", detail: "The note is larger than 2 MB." } };
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...model, entries: [{ ...entry, evidence }] })));
  panel();
  const summary = await screen.findByRole("list", { name: "Evidence for Song et al. 2023" });
  expect(within(summary).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Record: not checked", "PDF: same paper", "Quotes: not checked"]);
  fireEvent.click(screen.getByRole("button", { name: /^Song et al\. 2023/ }));
  expect(await screen.findByText("The note is larger than 2 MB.")).toBeTruthy();
});

const quiet = { record: { state: "not-checked" }, quotes: { state: "none" } } as const;

it.each([
  [{ state: "not-checked" }, "PDF: not checked", null],
  [{ state: "none" }, "PDF: none", null],
  [{ state: "same-paper" }, "PDF: same paper", null],
  [{ state: "doubtful", reasons: ["The title on page 1 differs.", "The first author is not on page 1."] }, "PDF: doubtful", "The title on page 1 differs. The first author is not on page 1."],
  [{ state: "different-paper" }, "PDF: different paper", null],
  [{ state: "no-author" }, "PDF: entry has no author", "The entry names no author, editor or organisation, so the PDF cannot be matched to it."],
  [{ state: "no-text" }, "PDF: no text layer", null],
  [{ state: "unreadable", reason: "The PDF is encrypted." }, "PDF: unreadable", "The PDF is encrypted."],
] as const)("shows the PDF state %o as its words, its detail and its attention mark", async (pdf, text, detail) => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...model, entries: [{ ...entry, evidence: { ...quiet, pdf } }] })));
  panel();
  const summary = await screen.findByRole("list", { name: "Evidence for Song et al. 2023" });
  expect(within(summary).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Record: not checked", text, "Quotes: none"]);
  const flagged = ["doubtful", "different-paper", "no-author", "no-text", "unreadable"].includes(pdf.state);
  expect(within(summary).queryAllByRole("img", { name: "needs attention" }).map((mark) => mark.closest("li")?.textContent)).toEqual(flagged ? [text] : []);
  fireEvent.click(screen.getByRole("button", { name: /^Song et al\. 2023/ }));
  await screen.findByText("Cited in");
  if (detail) expect(screen.getByText(detail)).toBeTruthy();
});

it.each([
  [{ state: "matches", source: "doi.org", readAt: "2026-11-26T10:00:00.000Z" }, "Record: matches", "Record matches the doi.org record, read 26 Nov 2026.", false],
  [{ state: "matches", source: "page", readAt: "2026-11-26T10:00:00.000Z" }, "Record: matches", "Record matches the page's own metadata, read 26 Nov 2026.", false],
  [{ state: "differs", source: "page", readAt: "2026-11-27T10:00:00.000Z", fields: ["title"] }, "Record: differs in title", "Record differs from the page's own metadata in title, read 27 Nov 2026.", true],
  [{ state: "not-checked" }, "Record: not checked", "Record not checked. Ask the agent to check this source to compare it with its record.", false],
] as const)("shows the record state %o with its source and date", async (record, text, detail, flagged) => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...model, entries: [{ ...entry, evidence: { ...quiet, pdf: { state: "same-paper" }, record } }] })));
  panel();
  const summary = await screen.findByRole("list", { name: "Evidence for Song et al. 2023" });
  expect(within(summary).getAllByRole("listitem")[0].textContent).toBe(text);
  expect(within(summary).queryAllByRole("img", { name: "needs attention" }).map((mark) => mark.closest("li")?.textContent)).toEqual(flagged ? [text] : []);
  fireEvent.click(screen.getByRole("button", { name: /^Song et al\. 2023/ }));
  expect(await screen.findByText(detail)).toBeTruthy();
});

it.each([
  [{ state: "none" }, { state: "same-paper" }, "Quotes: none", null, false],
  [{ state: "not-checked", lines: 2, reason: "no-pdf" }, { state: "none" }, "Quotes: 2 not checked", "Quotes need the PDF to be checked.", false],
  [{ state: "not-checked", lines: 1, reason: "pdf" }, { state: "different-paper" }, "Quotes: 1 not checked", "Quotes are checked only against a PDF of this paper.", false],
  [{ state: "checked", found: 2, notFound: [] }, { state: "same-paper" }, "Quotes: 2 found, 0 not found", null, false],
  [{ state: "not-checked", lines: null, reason: "note", detail: "The note cannot be read." }, { state: "same-paper" }, "Quotes: not checked", "The note cannot be read.", true],
] as const)("shows the quote state %o with its reason", async (quotes, pdf, text, detail, flagged) => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...model, entries: [{ ...entry, evidence: { record: { state: "not-checked" }, pdf, quotes } }] })));
  panel();
  const summary = await screen.findByRole("list", { name: "Evidence for Song et al. 2023" });
  expect(within(summary).getAllByRole("listitem")[2].textContent).toBe(text);
  expect(within(summary).queryAllByRole("img", { name: "needs attention" }).some((mark) => mark.closest("li")?.textContent === text)).toBe(flagged);
  fireEvent.click(screen.getByRole("button", { name: /^Song et al\. 2023/ }));
  await screen.findByText("Cited in");
  if (detail) expect(screen.getByText(detail)).toBeTruthy();
  expect(screen.queryByText(/There is no note at/)).toBeNull();
});

it("says there is no note, and where it would be, instead of no quotes", async () => {
  const evidence: Entry["evidence"] = { record: { state: "not-checked" }, pdf: { state: "same-paper" }, quotes: { state: "none" } };
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...model, entries: [{ ...entry, notes: false, evidence }] })));
  panel();
  const summary = await screen.findByRole("list", { name: "Evidence for Song et al. 2023" });
  expect(within(summary).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Record: not checked", "PDF: same paper", "Quotes: no note"]);
  expect(within(summary).queryAllByRole("img", { name: "needs attention" })).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: /^Song et al\. 2023/ }));
  expect(await screen.findByText("There is no note at notes/papers/song2023eeg.md, so there are no quotes to check.")).toBeTruthy();
});

it("names a linked note, a folder named like a note and a linked PDF as the real service reads them from disk", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "references-panel-"));
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), "references-outside-"));
  try {
    execFileSync("git", ["init", "-q"], { cwd: root });
    for (const folder of ["thesis", "references", "sources/papers", "notes/papers/rashid2018eeg.md"]) await fs.mkdir(path.join(root, folder), { recursive: true });
    await fs.writeFile(path.join(root, "thesis/main.tex"), "\\documentclass{article}\n\\begin{document}\nA finding.\n\\end{document}\n");
    await fs.copyFile(path.resolve(import.meta.dirname, "../../lib/bibliography/fixtures/library.bib"), path.join(root, "references/library.bib"));
    await fs.writeFile(path.join(outside, "song2023eeg.md"), '# EEG Conformer\n\n## Quotes\n\n- "Conformer is a lightweight solution for EEG decoding." (p. 9).\n');
    await fs.writeFile(path.join(outside, "song2023eeg.pdf"), `%PDF-1.4\n${"x".repeat(2048)}\n%%EOF\n`);
    await fs.symlink(path.join(outside, "song2023eeg.md"), path.join(root, "notes/papers/song2023eeg.md"));
    await fs.symlink(path.join(outside, "song2023eeg.pdf"), path.join(root, "sources/papers/song2023eeg.pdf"));
    const { bibliography, settleEvidence } = await import("@/lib/bibliography/service");
    const read = await bibliography(root).read(null);
    await settleEvidence(root);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(read)));
    panel();
    const rows = [
      ["Song et al. 2023", ["Record: not checked", "PDF: unreadable", "Quotes: not checked"], ["The PDF must be a regular file, never a symbolic link.", "The note must be a regular file, never a symbolic link."]],
      ["Rashid et al. 2018", ["Record: not checked", "PDF: none", "Quotes: not checked"], ["The note must be a regular file, not a folder."]],
    ] as const;
    for (const [label, parts, reasons] of rows) {
      const summary = await screen.findByRole("list", { name: `Evidence for ${label}` });
      expect(within(summary).getAllByRole("listitem").map((item) => item.textContent)).toEqual(parts);
      expect(within(summary).getAllByRole("img", { name: "needs attention" }).map((mark) => mark.closest("li")?.textContent)).toEqual(parts.filter((part) => part !== "Record: not checked" && part !== "PDF: none"));
      fireEvent.click(screen.getByRole("button", { name: new RegExp(`^${label}`) }));
      for (const reason of reasons) expect(await screen.findByText(reason)).toBeTruthy();
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(outside, { recursive: true, force: true });
  }
});

it("names a quote found on another page than a stated range, and marks the quotes part", async () => {
  const evidence: Entry["evidence"] = { record: { state: "not-checked" }, pdf: { state: "same-paper" }, quotes: { state: "checked", found: 1, notFound: [
    { quote: "Conformer is a lightweight solution for EEG decoding", at: { first: 1, last: 2 }, state: "other-page", foundAt: { first: 3, last: 3 } },
  ] } };
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...model, entries: [{ ...entry, evidence }] })));
  panel();
  const summary = await screen.findByRole("list", { name: "Evidence for Song et al. 2023" });
  expect(within(summary).getAllByRole("img", { name: "needs attention" }).map((mark) => mark.closest("li")?.textContent)).toEqual(["Quotes: 1 found, 1 not found"]);
  fireEvent.click(screen.getByRole("button", { name: /^Song et al\. 2023/ }));
  const misses = await screen.findByRole("list", { name: "Quotes not found for Song et al. 2023" });
  expect(misses.textContent).toBe("“Conformer is a lightweight solution for EEG decoding” (pp. 1–2): found on p. 3, not on the stated pp. 1–2");
});

it("shows the full paper title in a tooltip and unwrapped inside the expanded details", async () => {
  const longTitle = "A Very Long Multi-Clause Electroencephalography Foundation Model Paper Title That Would Previously Be Truncated Unreadably In A Narrow Sidebar Column";
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...model, entries: [{ ...entry, title: longTitle }] })));
  panel();
  const trigger = await screen.findByRole("button", { name: /^Song et al\. 2023/ });
  const titleSpan = within(trigger).getByTitle(longTitle);
  expect(titleSpan.textContent).toBe(longTitle);
  expect(document.querySelector("[data-slot='reference-full-title']")).toBeNull();
  fireEvent.click(trigger);
  const fullTitle = document.querySelector("[data-slot='reference-full-title']");
  expect(fullTitle?.textContent).toBe(longTitle);
  expect(fullTitle?.className).toContain("break-words");
});

it("surfaces a single top-level make pdf-reader remedy and unchecked count without expanding rows", async () => {
  const readerReason = "The PDF reader is not installed. Ask the author to run make pdf-reader once.";
  const first: Entry = {
    ...entry,
    evidence: {
      record: { state: "not-checked" },
      pdf: { state: "unreadable", reason: readerReason },
      quotes: { state: "not-checked", lines: 2, reason: "pdf" },
    },
  };
  const second: Entry = {
    ...entry,
    key: citeKey("rashid2018eeg")!,
    label: "Rashid et al. 2018",
    title: "Another Paper",
    evidence: {
      record: { state: "not-checked" },
      pdf: { state: "unreadable", reason: readerReason },
      quotes: { state: "none" },
    },
  };
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...model, entries: [first, second] })));
  panel();
  await screen.findByRole("listitem", { name: /^Song/ });
  const bar = document.querySelector("[data-slot='references-verification-summary']");
  expect(bar?.textContent).toContain("PDF verification unavailable for 2 sources. Run make pdf-reader once.");
  expect(bar?.textContent).toContain("2 records not yet checked.");
  expect(bar?.querySelector("code")?.textContent).toBe("make pdf-reader");
});

it("summarises multiple unchecked records at the top and stays hidden on a clean library", async () => {
  const second: Entry = {
    ...entry,
    key: citeKey("rashid2018eeg")!,
    label: "Rashid et al. 2018",
    title: "Another Paper",
    evidence: { record: { state: "not-checked" }, pdf: { state: "same-paper" }, quotes: { state: "none" } },
  };
  const first: Entry = {
    ...entry,
    evidence: { record: { state: "not-checked" }, pdf: { state: "same-paper" }, quotes: { state: "none" } },
  };
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...model, entries: [first, second] })));
  const view = panel();
  await screen.findByRole("listitem", { name: /^Song/ });
  const bar = document.querySelector("[data-slot='references-verification-summary']");
  expect(bar?.textContent).toContain("2 records not yet checked.");
  expect(bar?.textContent).not.toContain("make pdf-reader");

  view.unmount();
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(model)));
  panel();
  await screen.findByRole("listitem", { name: /^Song/ });
  expect(document.querySelector("[data-slot='references-verification-summary']")).toBeNull();
});
