import path from "node:path";
import { ESLint } from "eslint";
import { expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 30_000 });

const root = path.resolve(__dirname, "../../..");
const eslint = new ESLint({ cwd: root });

async function rejects(code: string, file: string) {
  const [result] = await eslint.lintText(code, { filePath: path.join(root, file) });
  expect(result.fatalErrorCount).toBe(0);
  return result.messages.some(({ ruleId }) => ruleId === "manuscript/private-storage");
}

it.each([
  ['import type { Env } from "@/lib/workspace/resolve";', "src/components/probe.tsx"],
  ['export * from "../workspace/./registry.ts";', "src/lib/backup/probe.ts"],
  ['export const load = () => import("../../src/lib/workspace/git.ts");', "scripts/helpers/probe.ts"],
  ['export const load = () => require("@/experiment-map/server/db");', "src/lib/agent/engine/probe.ts"],
  ['export type X = import("../server/docs.ts").DocTexts;', "src/experiment-map/canvas/probe.ts"],
  ['import { DatabaseSync } from "node:sqlite";', "src/experiment-map/server/probe.ts"],
  ['export const load = () => process.getBuiltinModule("node:sqlite");', "mac/probe.ts"],
  ['export const load = () => import("node:sqlite");', "scripts/probe.mjs"],
])("refuses %s in %s", async (code, file) => {
  expect(await rejects(code, file)).toBe(true);
});

it.each([
  ['import { workspace } from "@/lib/workspace";', "src/components/probe.tsx"],
  ['import { experimentMap } from "@/experiment-map/server/store";', "src/lib/backup/probe.ts"],
  ['import { resolve } from "./resolve.ts";', "src/lib/workspace/index.ts"],
  ['import { readLegacyCanvasFolder } from "./docs.ts";', "src/experiment-map/server/store.ts"],
  ['export const load = () => process.getBuiltinModule("node:sqlite");', "src/experiment-map/server/db.ts"],
  ['import { DatabaseSync } from "node:sqlite";', "src/lib/browser/engine.test.ts"],
])("allows %s in %s", async (code, file) => {
  expect(await rejects(code, file)).toBe(false);
});

it.each([
  ['export * from "../workspace/cutover.ts";', "src/lib/agent/probe.ts"],
  ['export const load = () => import("@/lib/workspace/cutover-files");', "scripts/probe.ts"],
  ['import type { Storage } from "@/lib/workspace/storage.ts";', "src/lib/agent/probe.ts"],
  ['export { openStorage } from "../workspace/storage.js";', "src/lib/backup/probe.ts"],
  ['export const load = () => import("../../src/lib/workspace/storage.ts");', "scripts/helpers/probe.ts"],
  ['export type Probe = import("@/lib/workspace/storage").Storage;', "src/app/api/probe.ts"],
  ['export const load = () => require("@/lib/workspace/storage");', "scripts/probe.mjs"],
])("keeps the storage implementation private: %s", async (code, file) => {
  expect(await rejects(code, file)).toBe(true);
});

it("allows the workspace to re-export the storage surface", async () => {
  expect(await rejects('export { openStorage } from "./storage.ts";', "src/lib/workspace/index.ts")).toBe(false);
  expect(await rejects('import { openStorage } from "@/lib/workspace";', "src/lib/agent/probe.ts")).toBe(false);
});

it.each([
  ['import type { DeskOutGrant } from "@/lib/latex/out-grant";', "src/app/api/probe.ts"],
  ['export * from "./out-grant.ts";', "src/lib/latex/probe.ts"],
  ['export const load = () => import("../src/lib/latex/out-grant.ts");', "scripts/tex-jail.ts"],
  ['export const load = () => require("../src/lib/latex/out-grant.ts");', "scripts/probe.mjs"],
  ['export type Probe = import("../latex/out-grant.ts").DeskOutGrant;', "src/lib/workspace/probe.ts"],
])("keeps desk output grants private: %s", async (code, file) => {
  expect(await rejects(code, file)).toBe(true);
});

it.each(["workspace", "jail", "jail.test", "out-grant.test"])("allows %s to use the grant", async (file) => {
  expect(await rejects('import { grantDeskOut } from "./out-grant.ts";', `src/lib/latex/${file}.ts`)).toBe(false);
});

it("refuses unrelated latex test files from importing out-grant", async () => {
  expect(await rejects('import { grantDeskOut } from "./out-grant.ts";', "src/lib/latex/other.test.ts")).toBe(true);
});

it("refuses adHocStorage and asStorage in non-test routes", async () => {
  expect(await rejects('import { adHocStorage } from "@/lib/workspace";', "src/app/api/probe/route.ts")).toBe(true);
  expect(await rejects('import { asStorage } from "@/lib/workspace";', "src/app/api/probe/route.ts")).toBe(true);
  expect(await rejects('import { adHocStorage } from "@/lib/workspace";', "src/app/api/probe/route.test.ts")).toBe(false);
});
