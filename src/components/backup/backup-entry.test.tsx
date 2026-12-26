// @vitest-environment jsdom
import "@/test/dom";

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SidebarProvider } from "@/components/ui/sidebar";
import type { BackupStatus } from "@/lib/backup/types";
import { BackupEntry } from "./backup-entry";

vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));

const at = "2026-11-29T21:40:00Z";
const copy = {
  folderInDrive: "iCloud Drive › Manuscript Backups › fixture-a1b2c3d4",
  capturedAt: at, pdfBuiltAt: "2026-11-29T21:39:00Z", fileCount: 34, historyCount: 2,
};
const ready = { kind: "ready", lastCheck: at, lastCopy: copy, pending: false, copying: false } satisfies BackupStatus;
const renderEntry = () => render(<SidebarProvider><BackupEntry /></SidebarProvider>);
let status: BackupStatus;
let visible: boolean;
let write: ((body: string) => Promise<BackupStatus>) | undefined;
let requests: { method: string; body: string }[];

beforeEach(() => {
  status = ready;
  requests = [];
  write = undefined;
  visible = true;
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visible ? "visible" : "hidden");
  vi.stubGlobal("fetch", async (url: string, { method = "GET", body }: RequestInit = {}) => {
    expect(url).toBe("/api/backup");
    requests.push({ method, body: String(body ?? "") });
    return Response.json(method === "POST" && write ? await write(String(body)) : status);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("shows the copy and recovery facts, and sends only the supported actions", async () => {
  renderEntry();
  fireEvent.click(await screen.findByRole("button", { name: /Backed up/ }));
  const dialog = await screen.findByRole("dialog", { name: "iCloud backup" });
  for (const text of [copy.folderInDrive, "Last backup", "Latest PDF build", "34", "2", "Latest/Manuscript.pdf", "History/"]) {
    expect(within(dialog).getByText(text)).toBeTruthy();
  }
  const reveal = within(dialog).getByRole("button", { name: "Show in Finder" }) as HTMLButtonElement;
  fireEvent.click(reveal);
  await waitFor(() => expect(reveal.disabled).toBe(false));
  let complete: (next: BackupStatus) => void = () => undefined;
  write = async () => new Promise<BackupStatus>((resolve) => { complete = resolve; });
  const now = within(dialog).getByRole("button", { name: "Back up now" }) as HTMLButtonElement;
  fireEvent.click(now);
  expect(now.disabled).toBe(true);
  expect(within(dialog).getByText("Manuscript is checking and copying your files.")).toBeTruthy();
  await act(async () => { complete({ ...ready, lastCopy: { ...copy, fileCount: 35 } }); });
  expect(within(dialog).getByText("35")).toBeTruthy();
  expect(requests.filter(({ method }) => method === "POST").map(({ body }) => JSON.parse(body))).toEqual([
    { kind: "reveal" }, { kind: "now" },
  ]);
});

it.each(["drive-unavailable", "invalid-configuration"] as const)("keeps a local pause actionable (%s)", async (reason) => {
  status = { kind: "paused", lastCheck: null, lastCopy: null, reason };
  renderEntry();
  fireEvent.click(await screen.findByRole("button", { name: /Backup paused/ }));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText(reason === "drive-unavailable" ? /Turn it on in System Settings/ : /Check MANUSCRIPT_BACKUP_DIR/)).toBeTruthy();
  expect(within(dialog).queryByRole("button", { name: "Show in Finder" })).toBeNull();
  expect((within(dialog).getByRole("button", { name: "Back up now" }) as HTMLButtonElement).disabled).toBe(false);
});

it("refreshes only while visible and stops all refreshes when the feature turns off", async () => {
  vi.useFakeTimers();
  renderEntry();
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(screen.queryByText("iCloud backup")).toBeTruthy();
  expect(requests).toHaveLength(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
  expect(requests).toHaveLength(2);
  visible = false;
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(requests).toHaveLength(2);
  visible = true;
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  expect(requests).toHaveLength(3);
  status = { kind: "off", reason: "mac-app-only", lastCopy: null };
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(requests).toHaveLength(4);
  expect(screen.queryByText("iCloud backup")).toBeNull();
  await act(async () => { window.dispatchEvent(new Event("focus")); await vi.advanceTimersByTimeAsync(30_000); });
  expect(requests).toHaveLength(4);
});

it("shows pending copy and missing PDF label when no build exists", async () => {
  status = {
    kind: "ready",
    lastCheck: at,
    lastCopy: { ...copy, pdfBuiltAt: null },
    pending: true,
    copying: false,
  };
  renderEntry();
  fireEvent.click(await screen.findByRole("button", { name: /Backed up/ }));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText("Changes are waiting to be backed up.")).toBeTruthy();
  expect(within(dialog).getByText("No PDF built yet")).toBeTruthy();
});

it("shows an alert when a backup action request fails", async () => {
  renderEntry();
  fireEvent.click(await screen.findByRole("button", { name: /Backed up/ }));
  const dialog = await screen.findByRole("dialog");
  write = async () => { throw new Error("network down"); };
  fireEvent.click(within(dialog).getByRole("button", { name: "Back up now" }));
  expect((await within(dialog).findByRole("alert")).textContent).toContain("Could not reach the backup service. Try again.");
});

it("prefers custom pause detail over the default issue message", async () => {
  status = { kind: "paused", lastCheck: at, lastCopy: null, reason: "invalid-configuration", detail: "Custom configuration detail." };
  renderEntry();
  fireEvent.click(await screen.findByRole("button", { name: /Backup paused/ }));
  expect(within(await screen.findByRole("dialog")).getByText("Custom configuration detail.")).toBeTruthy();
});

it("explains why an unreadable Experiment Map pauses the backup", async () => {
  status = { kind: "paused", lastCheck: at, lastCopy: copy, reason: "experiment-map-unavailable" };
  renderEntry();
  fireEvent.click(await screen.findByRole("button", { name: /Backup paused/ }));
  expect(within(await screen.findByRole("dialog")).getByText(/could not read a valid Experiment Map/)).toBeTruthy();
});

it("sends explicit mass-deletion acknowledgement from the mass-deletion pause and plain now when main.tex is missing", async () => {
  status = { kind: "paused", lastCheck: at, lastCopy: copy, reason: "mass-deletion" };
  const view = renderEntry();
  fireEvent.click(await screen.findByRole("button", { name: /Backup paused/ }));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText(/where pruning can remove it within the next few backups, so copy anything you need first/)).toBeTruthy();
  const now = within(dialog).getByRole("button", { name: "Back up now" }) as HTMLButtonElement;
  expect(now.disabled).toBe(false);
  fireEvent.click(now);
  await waitFor(() => expect(requests.some(({ method }) => method === "POST")).toBe(true));
  expect(JSON.parse(requests.find(({ method }) => method === "POST")!.body)).toEqual({
    kind: "now", acknowledge: "mass-deletion",
  });

  view.unmount();
  requests = [];
  status = {
    kind: "paused", lastCheck: at, lastCopy: copy, reason: "mass-deletion",
    detail: "thesis/main.tex was removed. Your last backup was kept. Restore thesis/main.tex before trying again.",
  };
  renderEntry();
  fireEvent.click(await screen.findByRole("button", { name: /Backup paused/ }));
  const missingDialog = await screen.findByRole("dialog");
  expect(within(missingDialog).getByText(/Restore thesis\/main\.tex/)).toBeTruthy();
  fireEvent.click(within(missingDialog).getByRole("button", { name: "Back up now" }));
  await waitFor(() => expect(requests.some(({ method }) => method === "POST")).toBe(true));
  expect(JSON.parse(requests.find(({ method }) => method === "POST")!.body)).toEqual({ kind: "now" });
});
