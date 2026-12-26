import { rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll } from "vitest";

// A test that reaches the real page-snapshot rung must never use the author's research profile or open a window.
const profile = path.join(os.tmpdir(), `manuscript-test-research-profile-${process.pid}`);
process.env.MANUSCRIPT_RESEARCH_PROFILE = profile;
process.env.MANUSCRIPT_RESEARCH_HEADLESS = "1";
afterAll(() => rmSync(profile, { recursive: true, force: true }));
