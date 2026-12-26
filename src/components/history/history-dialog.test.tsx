// @vitest-environment jsdom
import "@/test/dom";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Button } from "@/components/ui/button";
import type { Snapshot } from "@/lib/history/types";
import type { FileChange } from "@/lib/types";
import { historyRestored } from "./client";
import { HistoryDialog } from "./history-dialog";

const state = vi.hoisted(() => ({ refresh: vi.fn(), success: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: state.refresh }) }));
vi.mock("sonner", () => ({ toast: { success: state.success } }));

const path = "thesis/prose/introduction.tex";
const manual: Snapshot = { id: "manual", parentId: null, tree: "t1", kind: "manual", label: "Supervisor draft",
  createdAt: "2026-12-10T12:30:00Z", changedPaths: [path] };
const autosave: Snapshot = { ...manual, id: "auto", kind: "autosave", label: "Auto version", changedPaths: ["notes/example.md"] };
const file: FileChange = { path, status: "modified", drift: false, binary: false, hunks: [
  { id: "h1", header: "@@ -1 +1 @@", oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, decision: "pending",
    lines: [{ type: "del", text: "First draft." }, { type: "add", text: "Current draft." }] },
] };

let requests: ReturnType<typeof vi.fn>;
let restoreFails: boolean;

beforeEach(() => {
  vi.clearAllMocks();
  restoreFails = false;
  requests = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/history" && init?.method === "POST") return Response.json({ snapshot: { ...manual, id: "new", label: JSON.parse(String(init.body)).label } });
    if (url === "/api/history") return Response.json({ snapshots: [autosave, manual] });
    if (url.includes("/diff")) return Response.json({ files: [file] });
    if (url.includes("/restore")) return restoreFails ? Response.json({ error: "Another run is working on the introduction." }, { status: 409 })
      : Response.json({ safetySnapshot: { ...manual, id: "safe", kind: "before-restore" }, restoredPaths: [path], removedPaths: [] });
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal("fetch", requests);
});
afterEach(() => vi.unstubAllGlobals());

async function open(activePath?: string, blocked = false) {
  render(<HistoryDialog trigger={<Button>History</Button>} activePath={activePath} blocked={blocked} />);
  expect(requests).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "History" }));
  return screen.findByRole("dialog", { name: "Version history" });
}

it("starts in the active file filter, compares against disk, and switches between all versions and saved copies", async () => {
  const dialog = await open(path);
  expect(within(dialog).getByRole("button", { name: "This file", pressed: true })).toBeTruthy();
  expect(await within(dialog).findByText("Supervisor draft")).toBeTruthy();
  expect(within(dialog).queryByText("Auto version")).toBeNull();
  expect(await within(dialog).findByText("Show differences")).toBeTruthy();
  expect(requests).toHaveBeenCalledWith(`/api/history/manual/diff?path=${encodeURIComponent(path)}`, expect.anything());
  const details = within(dialog).getByText("Show differences").closest("details")!;
  details.open = true;
  fireEvent(details, new Event("toggle", { bubbles: true }));
  expect(await within(dialog).findByText("+ Current draft.")).toBeTruthy();
  expect(within(dialog).getByText("− First draft.")).toBeTruthy();

  fireEvent.click(within(dialog).getByRole("button", { name: "All" }));
  expect(await within(dialog).findByText("Auto version")).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "Saved copies" }));
  expect(within(dialog).queryByText("Auto version")).toBeNull();
});

it("saves a named copy immediately and selects it in the timeline", async () => {
  const dialog = await open(path);
  await within(dialog).findByText("Supervisor draft");
  fireEvent.change(within(dialog).getByRole("textbox", { name: "Copy name" }), { target: { value: "Before the meeting" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Save copy" }));
  expect(await within(dialog).findByRole("button", { name: /Before the meeting/, pressed: true })).toBeTruthy();
  expect(requests).toHaveBeenCalledWith("/api/history", expect.objectContaining({ method: "POST", body: JSON.stringify({ label: "Before the meeting" }) }));
  expect(state.success).toHaveBeenCalledWith("Copy saved.");
});

it("explains the safety copy, cancels without replacing, and refreshes after a confirmed file replacement", async () => {
  const dialog = await open(path);
  const refreshEditor = vi.fn();
  window.addEventListener(historyRestored, refreshEditor, { once: true });
  const replace = await within(dialog).findByRole("button", { name: `Replace file: ${path}` });
  fireEvent.click(replace);
  let alert = await screen.findByRole("alertdialog", { name: "Replace this file?" });
  expect(within(alert).getByText(/saves a safety copy/)).toBeTruthy();
  fireEvent.click(within(alert).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(requests.mock.calls.some(([url]) => url.includes("/restore"))).toBe(false);

  fireEvent.click(replace);
  alert = await screen.findByRole("alertdialog");
  fireEvent.click(within(alert).getByRole("button", { name: "Replace file" }));
  await waitFor(() => expect(state.refresh).toHaveBeenCalledTimes(1));
  expect(refreshEditor).toHaveBeenCalledTimes(1);
  expect(requests).toHaveBeenCalledWith("/api/history/manual/restore", expect.objectContaining({ body: JSON.stringify({ paths: [path] }) }));
});

it("requires separate confirmation for whole-thesis replacement and shows server refusals", async () => {
  restoreFails = true;
  const dialog = await open();
  expect(within(dialog).queryByRole("button", { name: "This file" })).toBeNull();
  await within(dialog).findByRole("button", { name: `Replace file: ${path}` });
  fireEvent.click(within(dialog).getByRole("button", { name: "Replace all thesis files" }));
  const alert = await screen.findByRole("alertdialog", { name: "Replace all thesis files?" });
  expect(within(alert).getByText(/Files absent from it will be removed/)).toBeTruthy();
  fireEvent.click(within(alert).getByRole("button", { name: "Replace all thesis files" }));
  expect(await within(dialog).findByText("Another run is working on the introduction.")).toBeTruthy();
  expect(requests).toHaveBeenCalledWith("/api/history/auto/restore", expect.objectContaining({ body: "{}" }));
  expect(state.refresh).not.toHaveBeenCalled();
});
