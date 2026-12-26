// @vitest-environment jsdom
import "@/test/dom";
import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DeskUnit } from "@/components/desk/desk";
import { WritingSplit } from "@/components/writing/split";
import { WritingWindow } from "@/components/writing/window";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("next/link", () => ({ default: ({ href, children }: { href: string; children: ReactNode }) => <a href={href}>{children}</a> }));
vi.mock("next/dynamic", () => ({ default: () => function LoadedLatex() { return <div aria-label="Loaded LaTeX" />; } }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));
vi.mock("@/components/ui/resizable", () => ({
  ResizablePanelGroup: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ResizablePanel: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ResizableHandle: () => <div />,
}));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));
import { Desk } from "@/components/desk/desk";

const model = { revision: "a".repeat(64), agentWorking: false, numbering: { state: "none" }, entries: [], sites: [], problems: [{ kind: "unreadableLibrary", line: 3 }], versions: {}, pdfInputs: [] };
const plan = { file: "thesis/plans/a.tex", absFile: "/repo/thesis/plans/a.tex", line: 1, endLine: 2 };
const unit: DeskUnit = { id: "sec", kind: "section", title: "Background", label: "sec:b", planLocation: plan, proseLocation: null, file: plan.file, absFile: plan.absFile, line: 1, endLine: 2,
  items: [], prose: [], counts: { have: 0, todo: 0, figure: 0, note: 0, words: 0 }, children: [], sources: [] };

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => url.startsWith("/api/bibliography") ? Response.json(model) : new Response("{}", { status: 404 })));
  vi.stubGlobal("open", vi.fn());
});
afterEach(() => { vi.unstubAllGlobals(); });

it("opens a source position in the editor when the section has no prose, and keeps the Section tab", async () => {
  render(
    <WritingWindow>
      <WritingSplit>
        <Desk unit={unit} />
      </WritingSplit>
    </WritingWindow>,
  );
  fireEvent.click(screen.getByRole("tab", { name: "References" }));
  fireEvent.click(await screen.findByRole("button", { name: "Could not read the library at line 3." }));
  expect(window.open).toHaveBeenCalledWith("vscode://file/repo/references/library.bib:3", "_self");
  expect(screen.getByRole("tab", { name: "Section" }).getAttribute("aria-selected")).toBe("true");
});
