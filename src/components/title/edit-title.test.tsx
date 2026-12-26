// @vitest-environment jsdom
import "@/test/dom";

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TitleResult, TitleView } from "@/lib/title/types";

const state = vi.hoisted(() => ({ refresh: vi.fn(), success: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: state.refresh }) }));
vi.mock("sonner", () => ({ toast: { success: state.success, error: vi.fn() } }));
import { EditTitle } from "./edit-title";

interface Call {
  url: string;
  body: Record<string, unknown>;
}

let calls: Call[];
let saveReply: () => Response | Promise<Response>;

const view = (text: string, markup = false): TitleView => ({ text, markup });
const saved = (result: TitleResult = { status: "saved" }) => () => Response.json(result);

beforeEach(() => {
  vi.clearAllMocks();
  calls = [];
  saveReply = saved();
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)) });
    return saveReply();
  }));
});

async function open(title: TitleView | null = view("My title"), subtitle: TitleView | null = view("My sub")) {
  const utils = render(<EditTitle title={title} subtitle={subtitle} />);
  fireEvent.click(screen.getByRole("button", { name: "Edit title" }));
  const dialog = await screen.findByRole("dialog", { name: "Thesis title" });
  return { ...utils, dialog };
}

const field = (dialog: HTMLElement, name: string) => within(dialog).getByRole("textbox", { name }) as HTMLTextAreaElement;
const type = (dialog: HTMLElement, name: string, value: string) => fireEvent.change(field(dialog, name), { target: { value } });
const press = (dialog: HTMLElement, name: string | RegExp) => fireEvent.click(within(dialog).getByRole("button", { name }));
const save = (dialog: HTMLElement) => within(dialog).getByRole("button", { name: "Save" }) as HTMLButtonElement;

describe("Edit title dialog", () => {
  it("opens with both fields seeded and focus in Title", async () => {
    const { dialog } = await open();
    expect(within(dialog).getByText("Save writes to thesis/metadata.tex. The title page and the PDF use it.")).toBeTruthy();
    expect(field(dialog, "Title").value).toBe("My title");
    expect(field(dialog, "Subtitle").value).toBe("My sub");
    await waitFor(() => expect(document.activeElement).toBe(field(dialog, "Title")));
  });

  it("disables Save with an empty title and with no change", async () => {
    const { dialog } = await open();
    expect(save(dialog).disabled).toBe(true);
    type(dialog, "Title", "  ");
    expect(save(dialog).disabled).toBe(true);
    type(dialog, "Title", "Changed");
    expect(save(dialog).disabled).toBe(false);
  });

  it("posts only the changed field, then toasts, closes and refreshes", async () => {
    const { dialog } = await open();
    type(dialog, "Subtitle", "New sub ");
    press(dialog, "Save");
    await waitFor(() => expect(state.refresh).toHaveBeenCalled());
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("/api/title");
    expect(calls[0].body).toEqual({ subtitle: "New sub" });
    expect(vi.mocked(fetch).mock.calls[0][1]).toMatchObject({ method: "POST", headers: { "content-type": "application/json" } });
    expect(state.success).toHaveBeenCalledWith("Title saved.");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("says Saved only after a save succeeds", async () => {
    let answer: (response: Response) => void = () => {};
    saveReply = () => new Promise<Response>((resolve) => { answer = resolve; });
    const { dialog } = await open();
    expect(within(dialog).queryByText(/\bsaved\b/i)).toBeNull();
    type(dialog, "Title", "Changed");
    press(dialog, "Save");
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(state.success).not.toHaveBeenCalled();
    expect(within(dialog).queryByText(/\bsaved\b/i)).toBeNull();
    answer(Response.json({ status: "held", sectionId: "intro" }));
    await within(dialog).findByRole("alert");
    expect(state.success).not.toHaveBeenCalled();
    saveReply = saved();
    press(dialog, "Save");
    await waitFor(() => expect(state.success).toHaveBeenCalledWith("Title saved."));
  });

  it("closes quietly on unchanged", async () => {
    saveReply = saved({ status: "unchanged" });
    const { dialog } = await open();
    type(dialog, "Title", "Other");
    press(dialog, "Save");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(state.success).not.toHaveBeenCalled();
  });

  it.each([
    [{ status: "held", sectionId: "intro" } as TitleResult, "Another save is in progress. Save the title when it ends."],
    [{ status: "moved" } as TitleResult, "thesis/metadata.tex changed while saving, or is missing. Try again."],
    [{ status: "refused", field: "title", message: "Give the thesis a title." } as TitleResult, "Give the thesis a title."],
  ])("shows %j and keeps the draft", async (result, line) => {
    saveReply = saved(result);
    const { dialog } = await open();
    type(dialog, "Title", "Typed");
    press(dialog, "Save");
    expect((await within(dialog).findByRole("alert")).textContent).toBe(line);
    expect(field(dialog, "Title").value).toBe("Typed");
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(state.refresh).not.toHaveBeenCalled();
    expect(field(dialog, "Title").getAttribute("aria-invalid")).toBe(result.status === "refused" ? "true" : "false");
  });

  it("shows a line for a network failure and for a non-200 answer", async () => {
    const { dialog } = await open();
    type(dialog, "Title", "Typed");
    saveReply = () => Promise.reject(new Error("offline"));
    press(dialog, "Save");
    expect((await within(dialog).findByRole("alert")).textContent).toBe("Could not save the title. Try again.");
    saveReply = () => new Response("no", { status: 500 });
    press(dialog, "Save");
    await waitFor(() => expect(calls).toHaveLength(2));
    expect((await within(dialog).findByRole("alert")).textContent).toBe("Could not save the title. Try again.");
    expect(field(dialog, "Title").value).toBe("Typed");
  });

  it("saves when Enter is pressed in Title", async () => {
    const { dialog } = await open();
    type(dialog, "Title", "By enter");
    fireEvent.keyDown(field(dialog, "Title"), { key: "Enter" });
    await waitFor(() => expect(calls[0]?.body).toEqual({ title: "By enter" }));
  });

  it("turns a pasted newline into a space", async () => {
    const { dialog } = await open();
    type(dialog, "Title", "one\ntwo");
    expect(field(dialog, "Title").value).toBe("one two");
  });

  it("warns when a field holds LaTeX markup", async () => {
    const { dialog } = await open(view("My \\emph{title}", true), view("My sub", false));
    expect(within(dialog).getByText("This holds LaTeX markup. If you change it here, it is saved as plain text.")).toBeTruthy();
  });
});
