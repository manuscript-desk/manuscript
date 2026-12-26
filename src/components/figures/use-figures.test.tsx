// @vitest-environment jsdom
import "@/test/dom";
import { useState } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SourceText } from "@/lib/latex/types";
import type { FigureCommand, FigureLibrary, FigureResult } from "@/lib/figures/types";

const context = vi.hoisted(() => ({ agentWorking: false, sources: [] as SourceText[], refresh: vi.fn(), toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
vi.mock("@/components/bibliography/provider", () => ({ useBibliography: () => context }));
vi.mock("next/navigation", () => ({ useRouter: () => context }));
vi.mock("sonner", () => ({ toast: context.toast }));
import { useFigures } from "./use-figures";
import { library } from "./test-data";

const caption: FigureCommand = { type: "caption", label: "fig:one" as never, caption: "New caption." };
const token = "f6448cd8-a2c3-4710-9b76-acf243808fe4";
let model: FigureLibrary;
let commands: FigureCommand[];

function FiguresConsumer() {
  const { library, run } = useFigures(true);
  const [result, setResult] = useState<FigureResult | null>(null);
  return <>
    <p>{library ? "Library loaded." : "Loading."}</p>
    <button onClick={() => void run(caption).then(setResult)}>Change caption</button>
    <output aria-label="Write result">{result?.status}</output>
  </>;
}

beforeEach(() => {
  vi.clearAllMocks();
  context.agentWorking = false;
  model = structuredClone(library);
  commands = [];
  vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
    if (init?.method !== "POST") return Response.json(model);
    const command = JSON.parse(String(init.body)) as FigureCommand;
    commands.push(command);
    return Response.json(command.type === "undo"
      ? { status: "undone", subject: "Undid the change." }
      : { status: "written", subject: "Changed the caption of fig:one.", undo: token });
  }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("posts the toast's Undo token, refreshes and shows the undone toast without another action", async () => {
  render(<FiguresConsumer />);
  await screen.findByText("Library loaded.");
  fireEvent.click(screen.getByRole("button", { name: "Change caption" }));
  await waitFor(() => expect(context.toast.success).toHaveBeenCalledWith("Changed the caption of fig:one.", expect.objectContaining({ action: expect.objectContaining({ label: "Undo" }) })));
  expect(commands).toEqual([caption]);
  expect(context.refresh).toHaveBeenCalledTimes(1);
  const options = context.toast.success.mock.calls[0][1] as { action: { onClick(): void } };
  await act(async () => { options.action.onClick(); });
  await waitFor(() => expect(context.toast.success).toHaveBeenLastCalledWith("Undid the change."));
  expect(commands).toEqual([caption, { type: "undo", token }]);
  expect(context.refresh).toHaveBeenCalledTimes(2);
  expect(context.toast.error).not.toHaveBeenCalled();
});

it.each(["local", "library"])("sends no POST while the agent is working according to the %s state", async (state) => {
  context.agentWorking = state === "local";
  model.agentWorking = state === "library";
  render(<FiguresConsumer />);
  await screen.findByText("Library loaded.");
  fireEvent.click(screen.getByRole("button", { name: "Change caption" }));
  await waitFor(() => expect(screen.getByLabelText("Write result").textContent).toBe("held"));
  expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "POST")).toEqual([]);
  expect(context.toast.error).toHaveBeenCalledWith("The agent is working. You can change figures when it finishes.");
  expect(context.refresh).not.toHaveBeenCalled();
});
