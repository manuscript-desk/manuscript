// @vitest-environment jsdom
import "@/test/dom";

import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SidebarProvider } from "@/components/ui/sidebar";
import type { WorkspaceStatus } from "@/lib/workspace";
import { WorkspaceEntry } from "./workspace-entry";

vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));

const active = {
  kind: "open", name: "First thesis", root: "/tmp/First thesis", branch: "thesis-review", isolated: true,
  canChoose: true, code: { root: "/tmp/feature", branch: "feature/storage" }, next: null,
} satisfies WorkspaceStatus;

function show(status: WorkspaceStatus, reply?: Response) {
  const fetcher = vi.fn(async (_url: string, request?: RequestInit) => {
    if (request?.method === "POST" && reply) return reply;
    return Response.json(status);
  });
  vi.stubGlobal("fetch", fetcher);
  render(<SidebarProvider><WorkspaceEntry /></SidebarProvider>);
  return fetcher;
}

async function open(label: RegExp = /Workspace: First thesis/) {
  fireEvent.click(await screen.findByRole("button", { name: label }));
  return within(await screen.findByRole("dialog", { name: "Workspace" }));
}

afterEach(() => vi.unstubAllGlobals());

it("shows the active name and branch and saves the next folder without replacing the active one", async () => {
  const next = "/tmp/Another thesis";
  const fetcher = show(active, Response.json({ ok: true, root: next, opens: "at-next-start" }));
  const button = await screen.findByRole("button", { name: "Workspace: First thesis, thesis-review, different checkout" });
  expect(within(button).getByText("Different checkout")).toBeTruthy();
  const dialog = await open();
  expect(dialog.getByText(active.root)).toBeTruthy();
  expect(dialog.getByText("/tmp/feature (feature/storage)")).toBeTruthy();

  fireEvent.change(dialog.getByRole("textbox", { name: "Thesis folder path" }), { target: { value: next } });
  fireEvent.click(dialog.getByRole("button", { name: "Save for next launch" }));
  expect((await dialog.findByRole("status")).textContent).toBe("Restart Manuscript to open the chosen folder.");
  expect(fetcher.mock.calls[1]).toMatchObject(["/api/workspace", { method: "POST", body: JSON.stringify({ root: next }) }]);
  expect(dialog.getByText("Folder for next launch")).toBeTruthy();
  expect(dialog.getByText(next)).toBeTruthy();
  expect(dialog.getByText(active.root)).toBeTruthy();
});

it("shows the reason for a failed open and keeps a rejected folder in the form", async () => {
  show({ kind: "unavailable", reason: "folder-missing", root: active.root, detail: "The selected thesis folder is unavailable.", canChoose: true },
    Response.json({ ok: false, detail: "Choose the folder containing thesis/main.tex." }, { status: 400 }));
  await screen.findByText("Workspace unavailable");
  const dialog = await open(/Workspace unavailable/);
  expect(dialog.getByText("The selected thesis folder is unavailable.")).toBeTruthy();
  const input = dialog.getByRole("textbox", { name: "Thesis folder path" });
  fireEvent.change(input, { target: { value: "/tmp/no-thesis" } });
  fireEvent.click(dialog.getByRole("button", { name: "Save workspace" }));
  expect((await dialog.findByRole("alert")).textContent).toBe("Choose the folder containing thesis/main.tex.");
  expect((input as HTMLInputElement).value).toBe("/tmp/no-thesis");
});

it("shows no different-checkout badge or chooser for an explicit workspace in the app checkout", async () => {
  show({ ...active, canChoose: false, code: null, branch: null });
  const dialog = await open();
  expect(screen.queryByText("Different checkout")).toBeNull();
  expect(dialog.queryByRole("textbox")).toBeNull();
  expect(dialog.getByText("MANUSCRIPT_ROOT")).toBeTruthy();
});
