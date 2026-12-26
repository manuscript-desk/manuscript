import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { latestBuiltPdf } from "./latest-pdf";

let root: string;
let builds: string;
beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "latest-pdf-")));
  builds = path.join(root, ".manuscript", "latex", "builds");
});
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

async function plant(name: string, startedAt: string, kind = "built", id = name) {
  const dir = path.join(builds, name);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, "record.json"), JSON.stringify({ id, startedAt, outcome: { kind } }));
  await fs.writeFile(path.join(dir, "main.pdf"), "PDF");
  return path.join(dir, "main.pdf");
}

it("returns null in an empty checkout without creating workspace state", async () => {
  expect(await latestBuiltPdf(root)).toBeNull();
  expect(await fs.readdir(root)).toEqual([]);
});

it("picks the newest recorded success by instant and leaves the builds in place", async () => {
  const older = await plant("1790000000009-1", "2026-11-28");
  const file = await plant("1790000000001-1", "2026-11-29T01:30:00+01:00");
  await plant("1790000000002-1", "2026-11-30T00:00:00Z", "failed");
  await plant("1790000000003-1", "2026-11-30T00:00:00Z", "built", "1790000000004-1");
  const link = await plant("1790000000004-1", "2026-11-30T00:00:00Z");
  await fs.unlink(link);
  await fs.symlink(older, link);
  await plant("wrong-folder", "2026-11-30T00:00:00Z");
  expect(await latestBuiltPdf(root)).toEqual({ build: "1790000000001-1", builtAt: "2026-11-29T01:30:00+01:00", file, bytes: 3,
    source: { root: builds, relative: "1790000000001-1/main.pdf" } });
  expect(await fs.readdir(builds)).toHaveLength(6);
});

it("can back up a legacy build with a date-only start record", async () => {
  const file = await plant("1790000000000-1", "2026-11-29");
  expect(await latestBuiltPdf(root)).toEqual({ build: "1790000000000-1", builtAt: "2026-11-29", file, bytes: 3,
    source: { root: builds, relative: "1790000000000-1/main.pdf" } });
});
