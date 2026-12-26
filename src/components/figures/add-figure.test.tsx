// @vitest-environment jsdom
import "@/test/dom";
import { useRef, useState } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { AddFigure } from "./add-figure";
import { library } from "./test-data";
import type { FiguresState } from "./use-figures";
let state: FiguresState;
beforeEach(() => { state = { library, error: null, agentWorking: false, last: null, run: vi.fn().mockResolvedValue({ status: "written", subject: "Added.", undo: "undo" }) }; });
function View() { const opener = useRef<HTMLButtonElement>(null); const [open, setOpen] = useState(true); return <><button ref={opener}>Add figure</button>{open && <AddFigure initial={null} opener={opener} state={state} onClose={() => setOpen(false)} />}</>; }
it("suggests a portable filename, uploads exact bytes and returns focus", async () => {
  render(<View />);
  const file = new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], "My Figure.PNG", { type: "image/png" });
  fireEvent.change(screen.getByLabelText("Figure file"), { target: { files: [file] } });
  expect((screen.getByRole("textbox", { name: "File name" }) as HTMLInputElement).value).toBe("my-figure.png");
  fireEvent.change(screen.getByRole("combobox", { name: "Folder" }), { target: { value: "diagrams" } });
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  await waitFor(() => expect(state.run).toHaveBeenCalledWith({ type: "add", name: "my-figure.png", folder: "diagrams", data: "iVBORw0KGgo=" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Add figure" })));
});
it("refuses unsupported types and keeps service errors in the dialogue", async () => {
  render(<View />);
  fireEvent.change(screen.getByLabelText("Figure file"), { target: { files: [new File(["svg"], "one.svg")] } });
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  expect(screen.getByRole("alert").textContent).toContain("pdfLaTeX cannot include this type"); expect(state.run).not.toHaveBeenCalled();
  vi.mocked(state.run).mockResolvedValue({ status: "refused", message: "Choose another name." });
  fireEvent.change(screen.getByLabelText("Figure file"), { target: { files: [new File(["png"], "one.png")] } });
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Choose another name."));
});
it("offers every upload extension in the file picker", () => {
  render(<View />);
  expect(screen.getByLabelText("Figure file").getAttribute("accept")).toBe(".png,.jpg,.jpeg,.pdf");
});
it("refuses a file one byte over 8 MB before uploading", () => {
  render(<View />);
  const file = new File([new Uint8Array(8_000_001)], "one.png", { type: "image/png" });
  fireEvent.change(screen.getByLabelText("Figure file"), { target: { files: [file] } });
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  expect(screen.getByRole("alert").textContent).toBe("This file is over 8 MB.");
  expect(state.run).not.toHaveBeenCalled();
});
it("uploads a file of exactly 8 MB", async () => {
  render(<View />);
  const file = new File([new Uint8Array(8_000_000)], "one.png", { type: "image/png" });
  fireEvent.change(screen.getByLabelText("Figure file"), { target: { files: [file] } });
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  await waitFor(() => expect(state.run).toHaveBeenCalledWith({ type: "add", name: "one.png", folder: "", data: expect.any(String) }));
  const command = vi.mocked(state.run).mock.calls[0][0];
  if (command.type !== "add") throw new Error("Expected an upload.");
  expect(atob(command.data).length).toBe(8_000_000);
});
