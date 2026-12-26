import { spawn, type ChildProcessByStdio } from "node:child_process";
import type { Readable } from "node:stream";

// globalThis, so that a module that `next dev` reloads keeps one set and one exit hook.
const holder = globalThis as typeof globalThis & { manuscriptProcessGroups?: Set<number> };
const groups = holder.manuscriptProcessGroups ??= watchExit(new Set());

function watchExit(live: Set<number>): Set<number> {
  process.on("exit", () => {
    for (const leader of live) killGroup(leader);
  });
  return live;
}

const groupGone = (leader: number): boolean => {
  try {
    process.kill(-leader, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
};

function forgetOnceGone(leader: number): void {
  if (groupGone(leader)) return void groups.delete(leader);
  const poll = setInterval(() => {
    if (!groupGone(leader)) return;
    clearInterval(poll);
    groups.delete(leader);
  }, 250);
  poll.unref();
}

export function killGroup(leader: number | undefined): void {
  if (leader === undefined) return;
  try {
    process.kill(-leader, "SIGKILL");
  } catch {
    // The group is already gone.
  }
}

/**
 * Starts a command as the leader of a new process group, so that `process.kill(-child.pid)` ends it and every process it starts.
 * A signal to the server's own group misses that group, so the group ends when this process exits.
 * The leader stays in the exit set until its whole group is gone, because a background job can outlive the leader and its pipes.
 */
export function spawnGroup(command: string, args: readonly string[], options: { cwd: string; env: NodeJS.ProcessEnv }): ChildProcessByStdio<null, Readable, Readable> {
  const child = spawn(command, args, { ...options, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  const leader = child.pid;
  if (leader !== undefined) {
    groups.add(leader);
    child.once("close", () => forgetOnceGone(leader));
  }
  return child;
}
