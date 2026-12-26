import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { acquireLock, releaseLock } from "@/lib/lock";
import { citeKey } from "@/lib/bibliography/cites";
import { researchBrowser } from "../browser/engine";
import { getPdf, PAGE_FAILED, PDF_ROUTES, type PdfContext } from "./pdf";
import { formatAdd } from "./server";

// These tests run the real page-snapshot rung; every failure happens before Chrome starts, and the fake Chrome stands in where no Chrome is installed.
const page = { kind: "page" as const, url: "https://www.who.int/news-room/fact-sheets/detail/photonic" };
const record = { title: "Photonic", authors: [], doi: null };
const key = citeKey("world2024photonic")!;
const added = { status: "added" as const, key };

let scratch: string;
let root: string;
let context: PdfContext;

beforeEach(async () => {
  scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "page-rung-test-")));
  root = path.join(scratch, "repo");
  await fs.mkdir(root);
  execFileSync("git", ["init", "-q"], { cwd: root });
  await acquireLock(root, { runId: "page-run", sectionId: "intro" });
  context = { root, runId: "page-run", signal: new AbortController().signal, onWrite: vi.fn() };
  vi.stubEnv("HOME", path.join(scratch, "home"));
  vi.stubEnv("MANUSCRIPT_RESEARCH_CHROME", path.join(import.meta.dirname, "../browser/fixtures/fake-chrome.mjs"));
});
afterEach(async () => {
  await researchBrowser(root).close();
  vi.unstubAllEnvs();
  await releaseLock(root, "page-run");
  await fs.rm(scratch, { recursive: true, force: true });
});

async function snapshotOutcome(profile: string) {
  vi.stubEnv("MANUSCRIPT_RESEARCH_PROFILE", profile);
  const outcome = await getPdf(page, key, record, context);
  return { outcome, text: formatAdd(added, outcome, PDF_ROUTES.page) };
}

it("keeps the research profile path out of the agent's text when the profile cannot be resolved", async () => {
  await fs.writeFile(path.join(scratch, "afile"), "");
  const { outcome, text } = await snapshotOutcome(path.join(scratch, "afile/profile"));
  expect(outcome).toEqual({ status: "refused", reason: PAGE_FAILED });
  expect(text).not.toContain(scratch);
  expect(text).not.toContain("ENOTDIR");
  expect(context.onWrite).not.toHaveBeenCalled();
});

it("gives the agent only the fixed refusal that names the fix, never profile file content, when the preferences are not JSON", async () => {
  const profile = path.join(scratch, "profile");
  await fs.mkdir(path.join(profile, "Default"), { recursive: true });
  await fs.writeFile(path.join(profile, "Default/Preferences"), "SECRET-COOKIE-VALUE-0123456789");
  const { outcome, text } = await snapshotOutcome(profile);
  expect(outcome).toEqual({ status: "none", reason: "Invalid research browser preferences. Delete Default/Preferences in the research profile folder (MANUSCRIPT_RESEARCH_PROFILE, by default ~/Library/Application Support/Manuscript/research-browser), and the next start writes a new one." });
  expect(text).not.toContain("SECRET");
  expect(text).not.toContain(scratch);
});

it("passes on the research browser's own fixed refusal", async () => {
  const { outcome, text } = await snapshotOutcome(path.join(root, "profile"));
  expect(outcome).toEqual({ status: "none", reason: "The research profile must be outside the repository." });
  expect(text).toBe(`Added with key ${key}. Cite it as \\cite{${key}}\nPDF: page snapshot not saved. The research profile must be outside the repository.`);
});
