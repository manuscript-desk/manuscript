import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { researchBrowser } from "../browser/engine";
import { callResearchTool, newLane, researchTools } from "./host";
import { BROWSE_FAILED } from "./server";

// These tests run the real browse host tool through the guard; every failure happens before Chrome starts, and the fake Chrome stands in where no Chrome is installed.
const url = "https://www.who.int/news-room/fact-sheets/detail/photonic";
const BROKEN_PREFERENCES = "Invalid research browser preferences. Delete Default/Preferences in the research profile folder (MANUSCRIPT_RESEARCH_PROFILE, by default ~/Library/Application Support/Manuscript/research-browser), and the next start writes a new one.";

let scratch: string;
let root: string;

beforeEach(async () => {
  scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "browse-errors-test-")));
  root = path.join(scratch, "repo");
  await fs.mkdir(root);
  execFileSync("git", ["init", "-q"], { cwd: root });
  vi.stubEnv("HOME", path.join(scratch, "home"));
  vi.stubEnv("MANUSCRIPT_RESEARCH_CHROME", path.join(import.meta.dirname, "../browser/fixtures/fake-chrome.mjs"));
  vi.stubEnv("MANUSCRIPT_RESEARCH_HEADLESS", "1");
});
afterEach(async () => {
  await researchBrowser(root).close();
  vi.unstubAllEnvs();
  await fs.rm(scratch, { recursive: true, force: true });
});

async function openWith(profile: string) {
  vi.stubEnv("MANUSCRIPT_RESEARCH_PROFILE", profile);
  const ctx = { root, runId: "browse-run", signal: new AbortController().signal, images: false };
  const outcome = await callResearchTool({ tools: researchTools(), ctx, onWrite: () => {}, lane: newLane(), running: new Set() }, "mcp__research__open_page", { url });
  return { outcome, text: outcome.content.map((part) => (part.type === "text" ? part.text : "")).join("") };
}

it("keeps the research profile path out of the agent's text when the profile cannot be resolved", async () => {
  await fs.writeFile(path.join(scratch, "afile"), "");
  const { outcome, text } = await openWith(path.join(scratch, "afile/profile"));
  expect(outcome).toEqual({ status: "failed", content: [{ type: "text", text: `Refused: ${BROWSE_FAILED}` }] });
  expect(text).not.toContain(scratch);
  expect(text).not.toContain("ENOTDIR");
});

it("gives the agent only the fixed refusal that names the fix, never profile file content, when the preferences are not JSON", async () => {
  const profile = path.join(scratch, "profile");
  await fs.mkdir(path.join(profile, "Default"), { recursive: true });
  await fs.writeFile(path.join(profile, "Default/Preferences"), "SECRET-COOKIE-VALUE-0123456789");
  const { outcome, text } = await openWith(profile);
  expect(outcome).toEqual({ status: "failed", content: [{ type: "text", text: `Refused: ${BROKEN_PREFERENCES}` }] });
  expect(text).not.toContain("SECRET");
  expect(text).not.toContain(scratch);
});
