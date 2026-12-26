// @vitest-environment jsdom
import "@/test/dom";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Bibliography, Entry } from "@/lib/bibliography/types";
import type { SourceText, BuildId } from "@/lib/latex/types";
import { citeKey, CITE_MIME } from "@/lib/bibliography/cites";

const state = vi.hoisted(() => ({ refresh: vi.fn(), toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
vi.mock("next/navigation", () => ({ useRouter: () => state }));
vi.mock("sonner", () => ({ toast: state.toast }));
import { BibliographyProvider, useBibliography } from "./provider";
import { CitedBlock } from "./cited";
import { ReferencesPanel } from "./references-panel";

const key = citeKey("song2023eeg")!;
const source = { path: "thesis/main.tex", text: "First finding.\n", version: "v1", editable: true } as SourceText;
const block = { line: 1, endLine: 1, text: "First finding.", words: 2 };
const entry = { key, type: "article", line: 1, label: "Song et al. 2023", title: "EEG Conformer", container: null, year: "2023", doi: "10.1109/tnsre.2022.3230250", paper: true, notes: false, use: { kind: "unused" } } as Entry;
let model: Bibliography;
let posts: unknown[];

beforeEach(() => {
  posts = [];
  model = { revision: "b".repeat(64) as Bibliography["revision"], agentWorking: false, numbering: { state: "none" }, entries: [entry], sites: [], problems: [], versions: { [source.path]: source.version }, pdfInputs: [] };
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === "POST") { posts.push(JSON.parse(String(init.body))); return Response.json({ status: "written", key, undo: "e4fca602-c3b7-43ee-af78-36644141815c" }); }
    return Response.json(model);
  }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function Hold() {
  const { setAgentWorking } = useBibliography();
  return <button onClick={() => setAgentWorking(true)}>Start the agent</button>;
}

function desk(text = source.text, rendered = block.text, onSection = vi.fn(), onSource = vi.fn()) {
  const current = { ...source, text };
  const currentBlock = { ...block, text: rendered };
  const unit = { title: "Background", file: current.path, items: [], prose: [currentBlock], children: [] };
  return render(<BibliographyProvider unit={unit} sources={[current]} root="/repo" sectionVisible onSection={onSection} onReferences={() => {}} onSource={onSource}>
    <CitedBlock path={source.path} block={currentBlock} /><ReferencesPanel /><Hold />
  </BibliographyProvider>);
}

it("shows the ghost at the insertion point and sends one drop intent with the exact anchor", async () => {
  desk();
  const row = await screen.findByRole("listitem", { name: /^Song/ });
  const data = new Map<string, string>();
  const transfer = { types: [CITE_MIME, "text/plain"], setData: (type: string, value: string) => data.set(type, value), getData: (type: string) => data.get(type) ?? "" };
  fireEvent.dragStart(row, { dataTransfer: transfer });
  const target = screen.getByRole("group", { name: "Cite here: First finding." });
  fireEvent.dragOver(target, { dataTransfer: transfer });
  expect(target.textContent).toBe("First finding [Song 2023].");
  expect(screen.getByLabelText("Citation preview")).toBeTruthy();
  const drop = new Event("drop", { bubbles: true, cancelable: true });
  Object.assign(drop, { dataTransfer: transfer });
  fireEvent(target, drop);
  expect(drop.defaultPrevented).toBe(true);
  await waitFor(() => expect(posts).toEqual([{ type: "cite", key, at: { path: source.path, line: 1, text: "First finding." } }]));
});

it("ignores plain text drops and hides targets as soon as the agent works", async () => {
  desk();
  await screen.findByRole("listitem", { name: /^Song/ });
  fireEvent.drop(screen.getByRole("group", { name: "Cite here: First finding." }), { dataTransfer: { types: ["text/plain"], getData: () => "\\cite{song2023eeg}" } });
  expect(posts).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Start the agent" }));
  expect(screen.queryByRole("group", { name: /^Cite here:/ })).toBeNull();
  expect(screen.getByRole("listitem", { name: /^Song/ }).getAttribute("draggable")).toBe("false");
});

it("uses a PDF number in the chip and sends uncite for the command's source column", async () => {
  model.entries = [{ ...entry, use: { kind: "numbered", number: 2 } }];
  model.numbering = { state: "current", build: "1760000000000-1" as BuildId };
  model.sites = [{ path: source.path, line: 1, column: 13, command: "cite", keys: [key], text: "First finding\\cite{song2023eeg}.", inPdf: true }];
  model.pdfInputs = [source.path];
  desk(model.sites[0].text + "\n", "First finding[song2023eeg].");
  const chip = await screen.findByRole("button", { name: "Citation [2]" });
  fireEvent.click(chip);
  fireEvent.click(await screen.findByRole("menuitem", { name: "Remove from this sentence" }));
  await waitFor(() => expect(posts).toEqual([{ type: "uncite", key, at: { path: source.path, line: 1, text: model.sites[0].text, column: 13 } }]));
});

it("goes to a visible Section target and otherwise reveals the site's file and line", async () => {
  const raw = "First finding\\cite{song2023eeg}.";
  model.entries = [{ ...entry, use: { kind: "numbered", number: 2 } }];
  model.sites = [
    { path: source.path, line: 1, column: 13, command: "cite", keys: [key], text: raw, inPdf: true },
    { path: "thesis/other.tex" as SourceText["path"], line: 4, column: 0, command: "cite", keys: [key], text: "\\cite{song2023eeg}", inPdf: false },
  ];
  const onSection = vi.fn();
  const onSource = vi.fn();
  desk(raw + "\n", "First finding[song2023eeg].", onSection, onSource);
  fireEvent.click(await screen.findByRole("button", { name: /^Song et al/ }));
  const goes = screen.getAllByRole("button", { name: "Go" });
  fireEvent.click(goes[0]);
  expect(onSection).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("group", { name: /^Cite here:/ }).className).toContain("ring-primary");
  fireEvent.click(within(screen.getByText("thesis/other.tex:4").closest("li")!).getByRole("button", { name: "Go" }));
  expect(onSource).toHaveBeenCalledWith({ path: "thesis/other.tex", line: 4 });
  await act(async () => { await new Promise((resolve) => requestAnimationFrame(resolve)); });
});

it("closes the hover card while the chip menu is open", async () => {
  model.entries = [{ ...entry, use: { kind: "numbered", number: 2 } }];
  model.numbering = { state: "current", build: "1760000000000-1" as BuildId };
  model.pdfInputs = [source.path];
  desk("First finding\\cite{song2023eeg}.\n", "First finding[song2023eeg].");
  const chip = await screen.findByRole("button", { name: "Citation [2]" });
  fireEvent.pointerEnter(chip);
  fireEvent.mouseEnter(chip);
  fireEvent.pointerMove(chip);
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 150)); });
  fireEvent.click(chip);
  await screen.findByRole("menu");
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 900)); });
  expect(document.querySelector("[data-slot=hover-card-content]")).toBeNull();
});
