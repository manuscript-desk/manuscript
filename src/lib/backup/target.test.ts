import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { ICLOUD_DRIVE, resolveTarget } from "./target";
import { storageHomes } from "../workspace/index.ts";

let tmp: string;
let root: string;
let home: string;
beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "backup-target-"));
  root = path.join(tmp, "project");
  home = path.join(tmp, "home");
  await fs.mkdir(root);
});
afterEach(async () => { await fs.rm(tmp, { recursive: true, force: true }); });

const target = (env: Record<string, string | undefined>, platform: NodeJS.Platform = "darwin", project = root, isolated = false, cacheDir = path.join(tmp, "cache", "workspace")) =>
  resolveTarget({ env, platform, workspace: { root: project, dataDir: path.join(tmp, "storage"), cacheDir, isolated }, temporaryRoots: [root], home, pid: 42 });

it("honours explicit off, validation and overrides ahead of automatic isolation", () => {
  expect(target({ MANUSCRIPT_BACKUP_DIR: " OFF " }, "linux")).toEqual({ kind: "off", reason: "disabled" });
  for (const value of ["", " ", "../backup"]) expect(target({ MANUSCRIPT_BACKUP_DIR: value }).kind).toBe("invalid");
  const parent = path.join(tmp, "copies");
  expect(target({ MANUSCRIPT_BACKUP_DIR: ` ${parent} `, VITEST: "true" }, "linux")).toEqual({ kind: "folder", parent, cloud: false });
});

it("rejects ancestor and descendant aliases of the project, iCloud and application data storage", async () => {
  const cloud = path.join(home, ...ICLOUD_DRIVE);
  const appData = path.join(home, "Library", "Application Support", "Manuscript");
  const alias = path.join(tmp, "alias");
  await fs.symlink(root, alias);
  for (const folder of [tmp, alias, path.join(alias, "new"), cloud, path.join(cloud, "scratch")]) {
    expect(target({ MANUSCRIPT_BACKUP_DIR: folder }, "darwin", root).kind).toBe("invalid");
  }
  for (const folder of [appData, path.join(tmp, "storage", "maps"), path.join(appData, "workspaces")]) {
    expect(target({ MANUSCRIPT_BACKUP_DIR: folder }, "darwin", root).kind).toBe("invalid");
  }
});

it("uses default iCloud only in the matching Mac launcher process with a non-isolated workspace", () => {
  const ordinary = path.join(tmp, "ordinary-project");
  const app = { MANUSCRIPT_APP_PROCESS: "42" };
  expect(target(app, "darwin", ordinary)).toEqual({
    kind: "folder", cloud: true, cloudDocsRoot: path.join(home, ...ICLOUD_DRIVE),
    parent: path.join(home, ...ICLOUD_DRIVE, "Manuscript Backups"),
  });
  expect(target(app)).toEqual({ kind: "off", reason: "isolated-run" });
  for (const scratch of ["/tmp/manuscript-scratch/repo", "/private/tmp/manuscript-scratch/repo"]) {
    expect(resolveTarget({
      env: app, platform: "darwin", workspace: { root: scratch, dataDir: path.join(tmp, "data"), cacheDir: path.join(tmp, "cache"), isolated: false }, home, pid: 42,
    })).toEqual({ kind: "off", reason: "isolated-run" });
  }
  const nonScratchHome = path.join(tmp, "non-scratch");
  const insideBackup = path.join(nonScratchHome, ...ICLOUD_DRIVE, "Manuscript Backups", "my-thesis");
  expect(resolveTarget({
    env: app, platform: "darwin", workspace: { root: insideBackup, dataDir: path.join(tmp, "data"), cacheDir: path.join(tmp, "cache"), isolated: false }, temporaryRoots: [root], home: nonScratchHome, pid: 42,
  })).toEqual({ kind: "off", reason: "isolated-run" });
  expect(target(app, "linux", ordinary)).toEqual({ kind: "off", reason: "mac-app-only" });
  expect(target({ MANUSCRIPT_APP_PROCESS: "41" }, "darwin", ordinary)).toEqual({ kind: "off", reason: "mac-app-only" });
  for (const isolation of [{ VITEST: "true" }, { VITEST_WORKER_ID: "1" }, { NODE_ENV: "test" }]) {
    expect(target({ ...app, ...isolation }, "darwin", ordinary)).toEqual({ kind: "off", reason: "isolated-run" });
  }
  expect(target({ ...app, MANUSCRIPT_ROOT: ordinary }, "darwin", ordinary, true))
    .toEqual({ kind: "off", reason: "isolated-run" });
});

it.each(["darwin", "linux"] as const)("rejects both directions of explicit cache overlap on %s", async (platform) => {
  const configured = path.join(tmp, "configured", "cache");
  const alias = path.join(tmp, "alias");
  await fs.symlink(configured, alias);
  for (const cache of [path.join(tmp, "cache", "workspace"), configured, storageHomes(platform, home).cache]) {
    for (const folder of [path.dirname(cache), cache, path.join(cache, "nested")]) {
      expect(target({ MANUSCRIPT_BACKUP_DIR: folder, MANUSCRIPT_CACHE_DIR: configured }, platform))
        .toMatchObject({ kind: "invalid", detail: expect.stringContaining("caches") });
    }
  }
  expect(target({ MANUSCRIPT_BACKUP_DIR: alias, MANUSCRIPT_CACHE_DIR: configured }, platform).kind).toBe("invalid");
});

it("rejects automatic iCloud overlap with selected, configured and platform caches", async () => {
  const app = { MANUSCRIPT_APP_PROCESS: "42" };
  const ordinary = path.join(tmp, "ordinary-project");
  const cloud = path.join(home, ...ICLOUD_DRIVE, "Manuscript Backups");
  for (const folder of [path.dirname(cloud), cloud, path.join(cloud, "nested")]) {
    expect(target(app, "darwin", ordinary, false, folder).kind).toBe("invalid");
    expect(target({ ...app, MANUSCRIPT_CACHE_DIR: folder }, "darwin", ordinary).kind).toBe("invalid");
  }
  const cache = storageHomes("darwin", home).cache;
  await fs.mkdir(path.dirname(cache), { recursive: true });
  await fs.symlink(cloud, cache);
  expect(target(app, "darwin", ordinary).kind).toBe("invalid");
  await expect(fs.lstat(cloud)).rejects.toMatchObject({ code: "ENOENT" });
});
