import { expect, it, vi } from "vitest";
import { researchBrowser as standIn } from "./no-research-browser";

vi.mock("@/lib/browser/engine", () => import("./no-research-browser"));

it("stands in for the research engine and fails every call", async () => {
  const { researchBrowser } = await import("@/lib/browser/engine");
  expect(researchBrowser).toBe(standIn);
  expect(() => researchBrowser("/repo")).toThrow("A research tool test reached the real research browser.");
  expect(standIn).toHaveBeenCalledOnce();
  standIn.mockClear();
});
