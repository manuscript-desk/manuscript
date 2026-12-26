// @vitest-environment jsdom
import "@/test/dom";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { PaneSurface, PaneToggle, WritingSplit } from "./split";
import { WritingWindow } from "./window";

afterEach(() => {
  window.history.replaceState(null, "", "/");
});

function Fixture({ children }: { children: React.ReactNode }) {
  return (
    <WritingWindow>
      <WritingSplit>{children}</WritingSplit>
    </WritingWindow>
  );
}

it("opens the companion pane from the Map toggle or the URL alias", () => {
  const view = render(<Fixture><PaneSurface /><PaneToggle map /></Fixture>);
  const toggle = screen.getByRole("button", { name: "Connect MCP" });
  expect(screen.queryByRole("complementary", { name: "Companion pane" })).toBeNull();
  fireEvent.click(toggle);
  expect(screen.getByRole("complementary", { name: "Companion pane" })).toBeTruthy();
  expect(window.location.search).toContain("pane=mcp");
  fireEvent.click(toggle);
  expect(window.location.search).not.toContain("pane=mcp");
  view.rerender(<Fixture><PaneSurface alias /><PaneToggle map /></Fixture>);
  expect(screen.getByRole("complementary", { name: "Companion pane" })).toBeTruthy();
});

it("renders WritingWindow with a flex-col child wrapper and toggles the pane with Cmd+.", () => {
  render(<Fixture><PaneSurface /><PaneToggle map /><input aria-label="Editor" /><div data-testid="canvas-child" /></Fixture>);
  const splitRoot = screen.getByTestId("canvas-child").closest(".group\\/split")!;
  const scrollPane = screen.getByTestId("canvas-child").parentElement!;
  const windowChildWrapper = splitRoot.parentElement!;
  const windowRoot = windowChildWrapper.parentElement!;
  expect(windowRoot.className).toContain("h-svh");
  expect(windowRoot.className).toContain("overflow-hidden");
  expect(windowChildWrapper.className).toContain("flex");
  expect(windowChildWrapper.className).toContain("flex-col");
  expect(windowChildWrapper.className).toContain("min-h-0");
  expect(windowChildWrapper.className).toContain("flex-1");
  expect(windowChildWrapper.className).toContain("overflow-hidden");
  expect(scrollPane.className).toContain("relative");
  expect(scrollPane.className).toContain("overscroll-y-contain");
  expect((splitRoot as HTMLElement).style.getPropertyValue("--pane-width")).toBe("40%");

  expect(screen.queryByRole("complementary", { name: "Companion pane" })).toBeNull();
  fireEvent.keyDown(window, { key: ".", metaKey: true });
  expect(screen.getByRole("complementary", { name: "Companion pane" })).toBeTruthy();

  const editor = screen.getByRole("textbox", { name: "Editor" });
  fireEvent.keyDown(editor, { key: ".", metaKey: true });
  expect(screen.getByRole("complementary", { name: "Companion pane" })).toBeTruthy();

  fireEvent.keyDown(window, { key: ".", metaKey: true });
  expect(screen.queryByRole("complementary", { name: "Companion pane" })).toBeNull();
});

it("uses lg: single-pane takeover on desk, hides inactive keepMounted tab panels, and shows tab overflow cues", () => {
  render(<Fixture><PaneSurface id="sec/a" title="Diagnosis Modalities" kind="section" alias /><PaneToggle /><div data-testid="desk-doc" /></Fixture>);

  const docWrapper = screen.getByTestId("desk-doc").parentElement!;
  expect(docWrapper.className).toContain("max-lg:hidden");
  expect(docWrapper.className).not.toContain("max-md:hidden");

  const separator = screen.getByRole("separator", { name: "Writing pane width" });
  expect(separator.className).toContain("lg:block");
  expect(separator.className).not.toContain("md:block");

  const aside = screen.getByRole("complementary", { name: "Companion pane" });
  expect(aside.className).toContain("lg:w-(--pane-width)");
  expect(aside.className).not.toContain("md:w-(--pane-width)");
  expect(aside.className).toContain("[&[hidden]]:hidden");

  const panels = aside.querySelectorAll('[role="tabpanel"]');
  expect(panels).toHaveLength(3);
  for (const panel of panels) {
    expect(panel.className).toContain("hidden");
    expect(panel.className).toContain("[&[hidden]]:hidden");
    expect(panel.className).toMatch(/data-\[selected\]:(flex|block)/);
  }

  const tablist = screen.getByRole("tablist", { name: "Panel" });
  Object.defineProperty(tablist, "clientWidth", { configurable: true, value: 120 });
  Object.defineProperty(tablist, "scrollWidth", { configurable: true, value: 280 });
  Object.defineProperty(tablist, "scrollLeft", { configurable: true, writable: true, value: 0 });
  fireEvent.scroll(tablist);
  expect(aside.querySelector('[data-slot="tabs-overflow-left"]')).toBeNull();
  expect(aside.querySelector('[data-slot="tabs-overflow-right"]')).not.toBeNull();

  tablist.scrollLeft = 60;
  fireEvent.scroll(tablist);
  expect(aside.querySelector('[data-slot="tabs-overflow-left"]')).not.toBeNull();
  expect(aside.querySelector('[data-slot="tabs-overflow-right"]')).not.toBeNull();

  tablist.scrollLeft = 160;
  fireEvent.scroll(tablist);
  expect(aside.querySelector('[data-slot="tabs-overflow-left"]')).not.toBeNull();
  expect(aside.querySelector('[data-slot="tabs-overflow-right"]')).toBeNull();

  fireEvent.click(screen.getByRole("tab", { name: "Figures" }));
  expect(screen.getByRole("tab", { name: "Figures" }).getAttribute("aria-selected")).toBe("true");
  fireEvent.click(screen.getByRole("tab", { name: "MCP" }));
  expect(screen.getByRole("tab", { name: "MCP" }).getAttribute("aria-selected")).toBe("true");
});
