import { storageHomes, type Workspace } from "../workspace/index.ts";
import os from "node:os";
import path from "node:path";
import { insideFolder } from "../same-folder.mts";
import type { BackupStatus } from "./types";

export const ICLOUD_DRIVE = ["Library", "Mobile Documents", "com~apple~CloudDocs"];
export const BACKUP_ROOT_NAME = "Manuscript Backups";

export type FolderTarget =
  | { kind: "folder"; parent: string; cloud: false }
  | { kind: "folder"; parent: string; cloud: true; cloudDocsRoot: string };

export type Target = FolderTarget
  | { kind: "off"; reason: Extract<BackupStatus, { kind: "off" }>["reason"] }
  | { kind: "invalid"; detail: string };

const overlaps = (a: string, b: string) => insideFolder(a, b) || insideFolder(b, a);

export function resolveTarget({ env, pid, platform, home, workspace, temporaryRoots = [os.tmpdir(), "/tmp", "/private/tmp"] }: {
  env: Readonly<Record<string, string | undefined>>;
  pid: number;
  platform: NodeJS.Platform;
  home: string;
  workspace: Pick<Workspace, "root" | "dataDir" | "cacheDir" | "isolated">;
  temporaryRoots?: readonly string[];
}): Target {
  const { root, dataDir, cacheDir } = workspace;
  const homes = storageHomes(platform, home);
  const cacheOverlap = (parent: string) => [cacheDir, env.MANUSCRIPT_CACHE_DIR, homes.cache]
    .some((folder) => folder && path.isAbsolute(folder) && overlaps(parent, folder));
  const privateOverlap = (parent: string) => [dataDir, env.MANUSCRIPT_DATA_DIR, homes.data, storageHomes("darwin", home).data]
    .some((folder) => folder && path.isAbsolute(folder) && overlaps(parent, folder));
  const invalidCache = { kind: "invalid", detail: "Choose a backup folder separate from Manuscript’s caches." } as const;
  const invalidData = { kind: "invalid", detail: "Choose a backup folder separate from Manuscript’s application data." } as const;
  const cloudDocsRoot = path.join(home, ...ICLOUD_DRIVE);
  const configured = env.MANUSCRIPT_BACKUP_DIR;
  if (configured !== undefined) {
    const parent = configured.trim();
    if (parent.toLowerCase() === "off") return { kind: "off", reason: "disabled" };
    if (!path.isAbsolute(parent) || parent.includes("\0")) {
      return { kind: "invalid", detail: "MANUSCRIPT_BACKUP_DIR must be an absolute path or 'off'." };
    }
    if (overlaps(parent, root)) {
      return { kind: "invalid", detail: "Choose a backup folder separate from the project." };
    }
    if (cacheOverlap(parent)) return invalidCache;
    const homeOverlap = overlaps(parent, home);
    if (homeOverlap && overlaps(parent, cloudDocsRoot)) {
      return { kind: "invalid", detail: "Unset MANUSCRIPT_BACKUP_DIR to use iCloud Drive." };
    }
    if (privateOverlap(parent)) return invalidData;
    return { kind: "folder", parent: path.resolve(parent), cloud: false };
  }

  if (platform !== "darwin") return { kind: "off", reason: "mac-app-only" };
  if (env.VITEST || env.VITEST_WORKER_ID || env.NODE_ENV === "test") {
    return { kind: "off", reason: "isolated-run" };
  }
  if (env.MANUSCRIPT_APP_PROCESS !== String(pid)) return { kind: "off", reason: "mac-app-only" };
  if (workspace.isolated) return { kind: "off", reason: "isolated-run" };
  if (temporaryRoots.some((dir) => insideFolder(root, dir))) {
    return { kind: "off", reason: "isolated-run" };
  }
  const parent = path.join(cloudDocsRoot, BACKUP_ROOT_NAME);
  if (overlaps(parent, root)) return { kind: "off", reason: "isolated-run" };
  if (cacheOverlap(parent)) return invalidCache;
  if (privateOverlap(parent)) return invalidData;
  return { kind: "folder", parent, cloud: true, cloudDocsRoot };
}
