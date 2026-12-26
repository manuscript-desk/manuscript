import { afterEach, expect, vi } from "vitest";

// A unit test of the research tools must never start the real research browser, so this stand-in fails and any call is reported.
// It is not a global setup file, because the engine's own tests need the real module.
export const researchBrowser = vi.fn((): never => { throw new Error("A research tool test reached the real research browser."); });

export function refuseResearchBrowser(): void {
  afterEach(() => {
    const calls = researchBrowser.mock.calls.length;
    researchBrowser.mockClear();
    expect(calls, "calls to the real research browser").toBe(0);
  });
}
