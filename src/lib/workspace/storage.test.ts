import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { holdTreeForRun, lockFile, RunLockedError, serializeWrites } from "@/lib/lock";
import { pdfPreviews } from "@/lib/figures/preview";
import { adHocStorage, openStorage, resetWorkspaceCache, workspace } from "./index.ts";

let dir: string;
let root: string;
const selected = (name: string, data = "data") => openStorage(workspace({
  MANUSCRIPT_ROOT: root, MANUSCRIPT_DATA_DIR: path.join(dir, data), MANUSCRIPT_CACHE_DIR: path.join(dir, name),
}));

beforeEach(async () => {
  dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "storage-seams-")));
  root = path.join(dir, "thesis");
  await fs.mkdir(root);
});
afterEach(async () => {
  resetWorkspaceCache();
  vi.unstubAllEnvs();
  await fs.rm(dir, { recursive: true, force: true });
});

it("separates selected state from checkout caches and never looks up the ambient selection for a fixture", async () => {
  const storage = selected("cache");
  vi.stubEnv("MANUSCRIPT_ROOT", root);
  vi.stubEnv("MANUSCRIPT_DATA_DIR", path.join(dir, "data"));
  const legacy = path.join(root, ".manuscript");
  const fixture = adHocStorage(root);
  expect(fixture).toMatchObject({ root, dataDir: legacy, cacheDir: legacy });
  expect(storage.key).not.toBe(fixture.key);
  expect(storage.tree).toMatchObject({ lock: path.join(legacy, "lock.json"), lockBreaker: path.join(legacy, "lock.json.break"),
    experimentMapWitness: path.join(legacy, "experiment-map-migrated.json"), binding: path.join(root, ".manuscript-storage/binding.json") });
  expect(storage.state.dir("research/evidence")).toBe(path.join(storage.dataDir, "research/evidence"));
  expect(storage.cache.dir("latex/builds")).toBe(path.join(storage.cacheDir, "latex/builds"));
  expect(fixture.cache.dir("latex/builds")).toBe(path.join(legacy, "latex/builds"));
  expect(selected("other-cache").key).not.toBe(storage.key);
  expect(selected("cache", "other-data").key).not.toBe(storage.key);
  expect(await fs.readdir(root)).toEqual([]);
});

it("makes a private cache on demand and ignores it in Git only for a checkout-local cache", async () => {
  const external = selected("cache");
  const isolated = openStorage(workspace({ MANUSCRIPT_ROOT: root }));
  await external.cache.ensure("bibliography/tmp");
  expect((await fs.stat(external.cacheDir)).mode & 0o777).toBe(0o700);
  expect(await fs.readdir(root)).toEqual([]);
  expect(await fs.readdir(external.cacheDir)).toEqual(["bibliography"]);
  await isolated.cache.ensure();
  expect(await fs.readFile(path.join(root, ".manuscript/.gitignore"), "utf8")).toBe("*\n");
  await fs.writeFile(path.join(root, ".manuscript/.gitignore"), "kept\n");
  await isolated.cache.ensure();
  expect(await fs.readFile(path.join(root, ".manuscript/.gitignore"), "utf8")).toBe("kept\n");
});

it("shares the lock and write queue across aliases and different storage locations", async () => {
  const alias = path.join(dir, "alias");
  await fs.symlink(root, alias, "dir");
  const one = selected("cache-one");
  const two = selected("cache-two", "data-two");
  expect(lockFile(alias)).toBe(lockFile(one));
  expect(lockFile(two)).toBe(lockFile(one));
  const hold = await holdTreeForRun(one, "test", "legacy-thesis", "the whole thesis");
  try {
    await expect(holdTreeForRun(selected("cache-two"), "other", "legacy-thesis", "the whole thesis")).rejects.toBeInstanceOf(RunLockedError);
    await expect(holdTreeForRun(two, "other", "legacy-thesis", "the whole thesis")).rejects.toMatchObject({ status: { reason: "storage-needs-recovery" } });
  } finally { await hold.release(); }
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const events: number[] = [];
  const first = serializeWrites(one, async () => { events.push(1); entered.resolve(); await release.promise; events.push(2); });
  await entered.promise;
  const second = serializeWrites(alias, async () => { events.push(3); });
  await Promise.resolve();
  release.resolve();
  await Promise.all([first, second]);
  expect(events).toEqual([1, 2, 3]);
});

it("keys the preview service by the root and both selected storage locations", () => {
  const service = pdfPreviews(selected("cache"));
  expect(pdfPreviews(selected("cache"))).toBe(service);
  expect(pdfPreviews(selected("other-cache"))).not.toBe(service);
  expect(pdfPreviews(selected("cache", "other-data"))).not.toBe(service);
  expect(pdfPreviews(adHocStorage(root))).not.toBe(service);
});
