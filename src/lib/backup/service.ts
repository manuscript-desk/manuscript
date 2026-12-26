import { execFile } from "node:child_process";
import os from "node:os";
import { openStorage, type Workspace } from "../workspace/index.ts";
import { promisify } from "node:util";
import { quickFingerprint } from "./capture";
import { backupIssue, ownedLane, runBackupPass } from "./folder";
import { EMPTY_SCHEDULE, markPassComplete, stepSchedule } from "./model";
import { resolveTarget, type Target } from "./target";
import type { BackupAction, BackupStatus } from "./types";

const TICK_MS = 15_000;
const FULL_CHECK_MS = 5 * 60_000;
const exec = promisify(execFile);

interface BackupService {
  status(): BackupStatus;
  act(action: BackupAction): Promise<BackupStatus>;
}

export function createBackupService({
  workspace, target, now = Date.now, platform = process.platform,
  reveal = async (folder) => { await exec("open", [folder]); },
}: {
  workspace: Workspace;
  target: Target;
  now?: () => number;
  platform?: string;
  reveal?: (folder: string) => Promise<void> | void;
}): BackupService & { tick(): Promise<void>; stop(): void } {
  const storage = openStorage(workspace);
  let current: BackupStatus = target.kind === "off" ? { ...target, lastCopy: null }
    : target.kind === "invalid" ? { kind: "paused", reason: "invalid-configuration", detail: target.detail, lastCheck: null, lastCopy: null }
    : { kind: "checking", lastCheck: null, lastCopy: null, copying: false };
  let schedule = EMPTY_SCHEDULE;
  let previousQuick: string | null = null;
  let running: Promise<boolean> | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;

  function advance(forced = false, allowMassDeletion = false): Promise<boolean> {
    if (running) return running;
    if (target.kind !== "folder") return Promise.resolve(false);
    running = (async () => {
      await storage.state.ensure("read");
      const quick = await quickFingerprint(workspace).catch((error) => `paused:${backupIssue(error)}`);
      const time = now();
      const changed = previousQuick !== null && quick !== previousQuick;
      previousQuick = quick;
      const step = stepSchedule(schedule, {
        now: time, changed, forced, periodic: schedule.lastPass !== null && time - schedule.lastPass >= FULL_CHECK_MS,
      });
      schedule = step.schedule;
      if (!step.run) {
        if (current.kind === "ready" && changed) current = { ...current, pending: true };
        return false;
      }

      if (current.kind === "ready") current = { ...current, copying: true };
      else if (current.kind !== "off") current = {
        kind: "checking", lastCheck: current.lastCheck, lastCopy: current.lastCopy, copying: true,
      };
      const result = await runBackupPass({ workspace, target, now, allowMassDeletion });
      const finished = now();
      const lastCheck = new Date(finished).toISOString();
      schedule = markPassComplete(schedule, finished, result.kind !== "paused");
      current = result.kind === "paused"
        ? { kind: "paused", lastCheck, lastCopy: result.copy ?? current.lastCopy, reason: result.reason, ...(result.detail ? { detail: result.detail } : {}) }
        : {
            kind: "ready", lastCheck, lastCopy: result.copy, pending: false, copying: false,
          };
      return true;
    })().catch((error) => {
      const finished = now();
      schedule = markPassComplete(schedule, finished, false);
      current = { kind: "paused", lastCheck: new Date(finished).toISOString(), lastCopy: current.lastCopy, reason: backupIssue(error) };
      return true;
    }).finally(() => { running = null; });
    return running;
  }

  if (target.kind === "folder") {
    timer = setInterval(() => { void advance(); }, TICK_MS);
    timer.unref();
    void advance();
  }
  return {
    status: () => current,
    tick: async () => { await advance(); },
    stop: () => clearInterval(timer),
    async act(action) {
      if (target.kind !== "folder" || current.kind === "off") return current;
      if (action.kind === "now") {
        const ran = running ? await running : false;
        const acknowledge = action.acknowledge === "mass-deletion" &&
          current.kind === "paused" && current.reason === "mass-deletion";
        if (!ran || acknowledge) {
          await advance(true, acknowledge);
        }
      } else if (platform === "darwin") {
        try { await reveal(await ownedLane(storage, target)); }
        catch (error) {
          current = { kind: "paused", reason: backupIssue(error), lastCheck: current.lastCheck, lastCopy: current.lastCopy };
        }
      }
      return current;
    },
  };
}

const state = globalThis as typeof globalThis & { manuscriptBackup?: Map<string, BackupService> };
const services = state.manuscriptBackup ??= new Map();

export function backup(workspace: Workspace): BackupService {
  const { key } = openStorage(workspace);
  let service = services.get(key);
  if (!service) {
    const env = process.env;
    const target = resolveTarget({
      env, pid: process.pid, platform: process.platform, home: os.homedir(), workspace,
    });
    service = createBackupService({ workspace, target });
    services.set(key, service);
  }
  return service;
}
