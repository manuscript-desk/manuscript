import { describe, expect, it } from "vitest";

import { allowStep } from "./policy";

describe("the writing agent and the Experiment Map", () => {
  it("refuses a press on Approve", () => {
    expect(allowStep({ ref: "approve", component: "button", label: "Approve", action: "press" })).toBe(false);
  });

  it("refuses a press on Approve even when the step carries a confirm notice", () => {
    const step = { ref: "approve", component: "button", label: "Approve", action: "press", confirm: "Approves a compute run." };
    expect(allowStep(step)).toBe(false);
  });

  it("refuses a press on Revoke", () => {
    expect(allowStep({ ref: "revoke", component: "button", label: "Revoke approval", action: "press" })).toBe(false);
  });

  it("refuses to set a map control that the desk does not expose", () => {
    expect(allowStep({ ref: "density", component: "toggle", label: "Density", action: "setValue", args: [["compact"]] })).toBe(false);
  });
});

describe("the writing agent and the thesis title", () => {
  it.each(["Edit title", "Save", "Suggest titles", "Suggest subtitles"])("refuses a press on %s", (label) => {
    expect(allowStep({ ref: "title", component: "button", label, action: "press" })).toBe(false);
  });
});
