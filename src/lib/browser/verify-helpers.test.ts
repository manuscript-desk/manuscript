import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LEASE_FILE, stopResearchBrowser, stopResearchBrowserAfterFailure } from "../../../.agents/skills/verify-manuscript/scripts/research-browser.mjs";
import { alive, processStart } from "./chrome-process.mjs";
import { PID_FILE } from "./lifecycle";

const fake = path.join(import.meta.dirname, "fixtures/fake-chrome.mjs");
let profile: string;
let chrome: ChildProcess | undefined;
beforeEach(async () => { profile = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "verify-research-"))); });
afterEach(async () => {
  vi.restoreAllMocks();
  chrome?.kill("SIGKILL"); chrome = undefined;
  await fs.rm(profile, { recursive: true, force: true });
});

async function launch() {
  chrome = spawn(fake, ["--remote-debugging-pipe", `--user-data-dir=${profile}`], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
  await new Promise((resolve) => chrome!.once("spawn", resolve));
  const pid = chrome.pid!;
  await fs.writeFile(path.join(profile, LEASE_FILE), JSON.stringify({ engine: randomUUID(), profile, owner: { pid: process.pid, started: await processStart(process.pid) }, chrome: { pid, started: await processStart(pid) } }));
  return pid;
}

it("reads the lease the engine writes", () => { expect(LEASE_FILE).toBe(PID_FILE); });

it.each([["", "an empty research browser lease"], ["{", "an unreadable research browser lease"], ['{"chrome":null}', "a lease with no Chrome yet"]])("tolerates the lease %j", async (text, note) => {
  await fs.writeFile(path.join(profile, LEASE_FILE), text);
  await expect(stopResearchBrowser(profile)).resolves.toEqual({ pid: null, note, survivor: false });
});

it("stops the recorded Chrome by its PID and leaves a dead or foreign PID alone", async () => {
  const pid = await launch();
  await expect(stopResearchBrowser(profile)).resolves.toEqual({ pid, note: `research Chrome ${pid} stopped`, survivor: false });
  await expect.poll(() => alive(pid)).toBe(false);
  await expect(stopResearchBrowser(profile)).resolves.toEqual({ pid, note: `research Chrome ${pid} was not running`, survivor: false });
});

it("treats ESRCH from a Chrome that exits between the check and the signal as stopped", async () => {
  const pid = await launch();
  const kill = process.kill.bind(process);
  vi.spyOn(process, "kill").mockImplementationOnce(() => { throw Object.assign(new Error("kill ESRCH"), { code: "ESRCH" }); }).mockImplementation(kill);
  await expect(stopResearchBrowser(profile)).resolves.toMatchObject({ pid });
  await expect.poll(() => alive(pid)).toBe(false);
});

it("never replaces the original error of a failed start", async () => {
  const pid = await launch();
  vi.spyOn(process, "kill").mockImplementation(() => { throw Object.assign(new Error("kill EPERM"), { code: "EPERM" }); });
  await expect(stopResearchBrowser(profile)).rejects.toThrow("EPERM");
  await expect(stopResearchBrowserAfterFailure(profile)).resolves.toEqual({ pid: null, note: "could not stop the research Chrome: kill EPERM", survivor: false });
  vi.restoreAllMocks();
  expect(await alive(pid)).toBe(true);
});

it("reports a PID that another process took since as no survivor and leaves that process alone", async () => {
  const other = spawn("/bin/sleep", ["30"]);
  await new Promise((resolve) => other.once("spawn", resolve));
  try {
    await fs.writeFile(path.join(profile, LEASE_FILE), JSON.stringify({ engine: randomUUID(), profile, owner: { pid: process.pid, started: await processStart(process.pid) }, chrome: { pid: other.pid, started: "Mon Jan  1 00:00:00 2001" } }));
    await expect(stopResearchBrowser(profile)).resolves.toEqual({ pid: other.pid, note: `research Chrome ${other.pid} was not running`, survivor: false });
    expect(await alive(other.pid!)).toBe(true);
  } finally { other.kill("SIGKILL"); }
});

it("reports a live process with the recorded PID and start time but no research Chrome flags as a survivor, without a signal", async () => {
  const other = spawn("/bin/sleep", ["30"]);
  await new Promise((resolve) => other.once("spawn", resolve));
  try {
    await fs.writeFile(path.join(profile, LEASE_FILE), JSON.stringify({ engine: randomUUID(), profile, owner: { pid: process.pid, started: await processStart(process.pid) }, chrome: { pid: other.pid, started: await processStart(other.pid!) } }));
    const kill = vi.spyOn(process, "kill");
    await expect(stopResearchBrowser(profile)).resolves.toEqual({ pid: other.pid, note: `research Chrome ${other.pid} was not running`, survivor: true });
    expect(kill).not.toHaveBeenCalled();
    expect(await alive(other.pid!)).toBe(true);
  } finally { other.kill("SIGKILL"); }
});
