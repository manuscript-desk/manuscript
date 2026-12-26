import { describe, expect, it } from "vitest";
import { ALLOWED_ACTIONS, allowStep, checkStep, type UiStep } from "./policy";

const step = (over: Partial<UiStep>): UiStep => ({ ref: "c1", action: "setValue", ...over });

describe("allowStep", () => {
  it.each<[string, UiStep]>([
    ["tabs to agent", step({ component: "tabs", label: "Panel", action: "setValue", args: ["agent"] })],
    ["tabs to changes", step({ component: "tabs", label: "Panel", action: "setValue", args: ["changes"] })],
    ["switch on", step({ component: "switch", label: "LaTeX source", action: "setChecked", args: [true] })],
    ["switch off", step({ component: "switch", label: "LaTeX source", action: "setChecked", args: [false] })],
    ["plan items all", step({ component: "toggle", label: "Plan items", args: [["all"]] })],
    ["plan items todo", step({ component: "toggle", label: "Plan items", args: [["todo"]] })],
    ["show a change", step({ component: "change-list", label: "Changes to review", action: "show", args: ["h1"] })],
  ])("allows %s", (_name, input) => {
    expect(allowStep(input)).toBe(true);
  });

  it.each<[string, UiStep]>([
    ["author References tab", step({ component: "tabs", label: "Panel", args: ["references"] })],
    ["author Figures tab", step({ component: "tabs", label: "Panel", args: ["figures"] })],
    ["author Document LaTeX tab", step({ component: "tabs", label: "Document", args: ["latex"] })],
    ["author Document Section tab", step({ component: "tabs", label: "Document", args: ["section"] })],
    ["author Code tab", step({ component: "tabs", label: "Code or PDF", args: ["code"] })],
    ["author PDF tab", step({ component: "tabs", label: "Code or PDF", args: ["pdf"] })],
    ["author Code toggle", step({ component: "toggle", label: "Code or PDF", args: [["code"]] })],
    ["author PDF toggle", step({ component: "toggle-group", label: "Code or PDF", args: [["pdf"]] })],
    ["author Dark theme switch", step({ component: "switch", label: "Dark theme", action: "setChecked", args: [true] })],
    ["press", step({ component: "button", label: "Keep", action: "press" })],
    ["press on an exposed control", step({ component: "tabs", label: "Panel", action: "press", args: ["agent"] })],
    ["confirm set", step({ component: "tabs", label: "Panel", args: ["agent"], confirm: "Commit" })],
    ["unknown label", step({ component: "tabs", label: "Desk view", args: ["agent"] })],
    ["unknown component", step({ component: "input", label: "Panel", args: ["agent"] })],
    ["no component", step({ label: "Panel", args: ["agent"] })],
    ["unknown tab value", step({ component: "tabs", label: "Panel", args: ["settings"] })],
    ["tab value null", step({ component: "tabs", label: "Panel", args: [null] })],
    ["two tab values", step({ component: "tabs", label: "Panel", args: ["agent", "changes"] })],
    ["switch with a string", step({ component: "switch", label: "LaTeX source", action: "setChecked", args: ["true"] })],
    ["switch with the wrong action", step({ component: "switch", label: "LaTeX source", args: [true] })],
    ["plan items bare value", step({ component: "toggle", label: "Plan items", args: ["todo"] })],
    ["plan items as a toggle group", step({ component: "toggle-group", label: "Plan items", args: [["todo"]] })],
    ["plan items unknown", step({ component: "toggle", label: "Plan items", args: [["figure"]] })],
    ["plan items two", step({ component: "toggle", label: "Plan items", args: [["all", "todo"]] })],
    ["plan items empty", step({ component: "toggle", label: "Plan items", args: [[]] })],
    ["show without an id", step({ component: "change-list", label: "Changes to review", action: "show", args: [] })],
    ["show with a number", step({ component: "change-list", label: "Changes to review", action: "show", args: [1] })],
    ["the single All toggle", step({ component: "toggle", label: "All", action: "setValue", args: [["all"]] })],
    ["a label that only contains an allowed one", step({ component: "tabs", label: "Panel two", args: ["agent"] })],
  ])("refuses %s", (_name, input) => {
    expect(allowStep(input)).toBe(false);
  });

  it("treats missing args as empty", () => {
    expect(allowStep(step({ component: "tabs", label: "Panel" }))).toBe(false);
  });
});

describe("checkStep", () => {
  it.each(ALLOWED_ACTIONS)("accepts %s", (action) => {
    expect(checkStep({ ref: "x", action })).toEqual({ ok: true });
  });

  it.each(["press", "confirm", "click", "open", "setOpen", "submit", "remove", "SetValue", ""])("refuses %j", (action) => {
    const result = checkStep({ ref: "x", action });
    expect(result.ok).toBe(false);
  });

  it("explains a refusal in words the agent can act on", () => {
    const result = checkStep({ ref: "Keep", action: "press" });
    expect(result).toMatchObject({ ok: false });
    expect(!result.ok && result.message).toContain("author");
  });

  it.each([null, undefined, "x", 3, [], {}, { ref: "x" }, { action: "setValue" }, { ref: "", action: "setValue" }, { ref: 1, action: "setValue" }])(
    "refuses a malformed step %j",
    (input) => {
      expect(checkStep(input).ok).toBe(false);
    },
  );
});
