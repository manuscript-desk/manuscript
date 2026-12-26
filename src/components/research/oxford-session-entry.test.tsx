// @vitest-environment jsdom
import "@/test/dom";

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SidebarProvider } from "@/components/ui/sidebar";
import { MS_PER_DAY, type OxfordSessionView } from "@/lib/browser/oxford-session-types";
import { OxfordSessionEntry } from "./oxford-session-entry";

vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));

const now = Date.parse("2026-12-02T12:00:00.000Z");
const signedInAt = new Date(now - 2 * MS_PER_DAY).toISOString();
const expiresAt = new Date(now + 5 * MS_PER_DAY).toISOString();
const recorded: OxfordSessionView = {
  configured: true,
  session: { kind: "recorded", signedInAt, reuseFrom: signedInAt, expiresAt },
  maxAgeDays: 7, timeMachine: "excluded", busy: false,
};
let view: OxfordSessionView;
let requests: { method: string; body: string }[];
let refuse = false;
let refusePatch = false;
let get: () => Promise<Response>;

beforeEach(() => {
  view = recorded;
  refuse = false;
  refusePatch = false;
  requests = [];
  get = async () => Response.json(view);
  vi.spyOn(Date, "now").mockReturnValue(now);
  vi.stubGlobal("fetch", async (url: string, { method = "GET", body }: RequestInit = {}) => {
    expect(url).toBe("/api/research/oxford-session");
    requests.push({ method, body: String(body ?? "") });
    if (method === "GET") return get();
    if (method === "PATCH") {
      if (refusePatch) return Response.json({ error: "Could not save the limit." }, { status: 503 });
      view = { ...view, ...JSON.parse(String(body)) };
    }
    if (method === "DELETE") {
      if (refuse) return Response.json({ code: "busy", error: "Wait for the hand-over to finish." }, { status: 409 });
      view = { ...view, session: { kind: "none" } };
    }
    return Response.json(view);
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const show = () => render(<SidebarProvider><OxfordSessionEntry /></SidebarProvider>);
const openEntry = async (name: string) => {
  fireEvent.click(await screen.findByRole("button", { name: `Institutional library: ${name}` }));
  return screen.findByRole("dialog", { name: "Institutional library session" });
};
const open = async () => {
  return openEntry("Signed in 2 days ago");
};
const confirm = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Forget the library session on this Mac" }));
  return screen.findByRole("alertdialog", { name: "Forget the library session?" });
};
const limitValue = (el: HTMLElement) => el.querySelector("[data-slot='select-value']")?.textContent;
const chooseLimit = async (dialog: HTMLElement, optionName: string) => {
  fireEvent.click(within(dialog).getByRole("combobox", { name: "Local reuse limit" }));
  const option = await screen.findByRole("option", { name: optionName });
  await act(async () => {
    fireEvent.pointerDown(option, { pointerType: "mouse" });
    fireEvent.click(option);
  });
};

it("hides the sidebar entry completely when no institutional library proxy is configured", async () => {
  view = { ...recorded, configured: false, session: { kind: "none" } };
  show();
  await waitFor(() => expect(requests).toHaveLength(1));
  expect(screen.queryByRole("button", { name: /Institutional library/i })).toBeNull();
  expect(screen.queryByText(/Institutional library/i)).toBeNull();
});

it("shows the sign-in age, exact dates and Time Machine status, and updates the local limit", async () => {
  show();
  const dialog = await open();
  expect(within(dialog).getByText("Excluded from Time Machine")).toBeTruthy();
  expect(Array.from(dialog.querySelectorAll("time"), (el) => el.dateTime)).toEqual([signedInAt, expiresAt]);
  const limit = within(dialog).getByRole("combobox", { name: "Local reuse limit" });
  expect(limitValue(limit)).toBe("7 days");
  await chooseLimit(dialog, "3 days");
  expect(limitValue(limit)).toBe("3 days");
  expect(requests.filter(({ method }) => method !== "GET")).toEqual([{ method: "PATCH", body: '{"maxAgeDays":3}' }]);
});

it("cancels without sending DELETE and confirms exactly once with the local confirmation body", async () => {
  show();
  await open();
  const confirmation = await confirm();
  expect(within(confirmation).getByText(/does not end sessions on other devices/)).toBeTruthy();
  fireEvent.click(within(confirmation).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(requests.some(({ method }) => method === "DELETE")).toBe(false);
  fireEvent.click(within(await confirm()).getByRole("button", { name: "Forget session" }));
  expect(await screen.findByText("Library session forgotten on this Mac.")).toBeTruthy();
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(requests.filter(({ method }) => method === "DELETE")).toEqual([{ method: "DELETE", body: '{"confirm":"forget"}' }]);
});

it("keeps the confirmation open after a conflict and shows the server's retry message", async () => {
  refuse = true;
  show();
  await open();
  const confirmation = await confirm();
  fireEvent.click(within(confirmation).getByRole("button", { name: "Forget session" }));
  expect((await within(confirmation).findByRole("alert")).textContent).toBe("Wait for the hand-over to finish.");
  expect(screen.getByRole("alertdialog")).toBe(confirmation);
  expect(requests.filter(({ method }) => method === "DELETE")).toHaveLength(1);
});

it("refreshes on focus and open, and ignores an older GET that finishes after a mutation", async () => {
  show();
  const dialog = await open();
  expect(requests.filter(({ method }) => method === "GET")).toHaveLength(2);
  let complete!: (response: Response) => void;
  get = () => new Promise((resolve) => { complete = resolve; });
  fireEvent.focus(window);
  expect(requests.filter(({ method }) => method === "GET")).toHaveLength(3);
  const limit = within(dialog).getByRole("combobox", { name: "Local reuse limit" });
  await chooseLimit(dialog, "14 days");
  await act(async () => { complete(Response.json(recorded)); });
  expect(limitValue(limit)).toBe("14 days");
});

it("clears the old age limit and busy state when a refresh fails", async () => {
  view = { ...recorded, maxAgeDays: 45, busy: true };
  show();
  const dialog = await open();
  const limit = within(dialog).getByRole("combobox", { name: "Local reuse limit" });
  const forget = within(dialog).getByRole<HTMLButtonElement>("button", { name: "Forget the library session on this Mac" });
  expect(limitValue(limit)).toBe("45 days");
  expect(forget.disabled).toBe(true);
  get = async () => new Response(null, { status: 503 });
  await act(async () => { fireEvent.focus(window); });
  expect(within(dialog).getByRole("status").textContent).toBe("Session status unavailable");
  expect(limitValue(limit)).toBe("Choose a limit");
  fireEvent.click(limit);
  expect(screen.queryByRole("option", { name: "45 days" })).toBeNull();
  expect(forget.disabled).toBe(false);
  expect(within(dialog).queryByText(/research browser is busy/)).toBeNull();
});

it("clears save and Forget failures across dialog and confirmation transitions", async () => {
  refusePatch = refuse = true;
  show();
  const dialog = await open();
  const failSave = async () => {
    await chooseLimit(dialog, "3 days");
    expect((await within(dialog).findByRole("alert")).textContent).toBe("Could not save the limit.");
  };
  await failSave();
  const confirmation = await confirm();
  expect(within(confirmation).queryByRole("alert")).toBeNull();
  fireEvent.click(within(confirmation).getByRole("button", { name: "Forget session" }));
  expect((await within(confirmation).findByRole("alert")).textContent).toBe("Wait for the hand-over to finish.");
  fireEvent.click(within(confirmation).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(within(dialog).queryByRole("alert")).toBeNull();
  await failSave();
  fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(within(await open()).queryByRole("alert")).toBeNull();
});

it("guides repair of an unreadable policy and lets the author select seven days", async () => {
  view = { ...recorded, maxAgeDays: null, session: { kind: "unrecorded" } };
  show();
  const dialog = await openEntry("No recorded sign-in");
  expect(within(dialog).getByRole("alert").textContent).toContain("The saved age limit is unreadable");
  const limit = within(dialog).getByRole("combobox", { name: "Local reuse limit" });
  expect(limitValue(limit)).toBe("Choose a limit");
  await chooseLimit(dialog, "7 days");
  expect(limitValue(limit)).toBe("7 days");
  expect(within(dialog).queryByRole("alert")).toBeNull();
  expect(requests.filter(({ method }) => method === "PATCH")).toEqual([{ method: "PATCH", body: '{"maxAgeDays":7}' }]);
});

it("only saves whole custom limits from 1 to 90 days", async () => {
  show();
  const dialog = await open();
  const limit = within(dialog).getByRole("combobox", { name: "Local reuse limit" });
  await chooseLimit(dialog, "Custom…");
  const input = within(dialog).getByRole<HTMLInputElement>("spinbutton", { name: "Custom limit in days" });
  const save = within(dialog).getByRole<HTMLButtonElement>("button", { name: "Save" });
  for (const value of ["", "0", "91", "1.5"]) {
    fireEvent.change(input, { target: { value } });
    expect(save.disabled).toBe(true);
    fireEvent.click(save);
  }
  expect(requests.filter(({ method }) => method === "PATCH")).toEqual([]);
  fireEvent.change(input, { target: { value: "45" } });
  fireEvent.click(save);
  await waitFor(() => expect(limitValue(limit)).toBe("45 days"));
  expect(within(dialog).queryByRole("spinbutton")).toBeNull();
  expect(requests.filter(({ method }) => method === "PATCH")).toEqual([{ method: "PATCH", body: '{"maxAgeDays":45}' }]);
});

it("dismisses the forgotten message when the next poll finds a sign-in", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  show();
  const dialog = await open();
  fireEvent.click(within(await confirm()).getByRole("button", { name: "Forget session" }));
  expect(await screen.findByText("Library session forgotten on this Mac.")).toBeTruthy();
  view = recorded;
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(within(dialog).getByRole("status").textContent).toBe("Signed in 2 days ago");
  expect(screen.queryByText("Library session forgotten on this Mac.")).toBeNull();
});
