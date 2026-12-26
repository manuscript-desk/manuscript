import { randomUUID } from "node:crypto";
import { existingResearchBrowser, type ResearchBrowser } from "./engine";
import { claimLease, clearStaleSingleton, isProfileInUse } from "./lifecycle";
import { coldForgets, readOxfordSession, scrubOxfordSession, setOxfordAgeLimit, waitColdForget, type OxfordSessionOptions } from "./oxford-session";
import type { ForgetOxfordSessionResult, OxfordSessionView } from "./oxford-session-types";
import { inspectResearchProfile } from "./profile";

const busyMessage = "The research browser is busy. Wait for it to finish or skip the current hand-over, then try again.";

async function withProfileConflict(body: () => Promise<boolean | void>): Promise<ForgetOxfordSessionResult> {
  try {
    return await body() === false ? { ok: false, code: "busy", message: busyMessage } : { ok: true };
  } catch (error) {
    if (!isProfileInUse(error)) throw error;
    return { ok: false, code: "profile-in-use", message: error.message };
  }
}

async function forgetProfile(profile: string): Promise<void> {
  const lease = await claimLease(profile, randomUUID(), { staleChrome: "refuse" });
  try {
    await clearStaleSingleton(profile);
    await scrubOxfordSession(profile, "forget");
  } finally { await lease.release(); }
}

export async function forgetOxfordSession(
  root: string, options: OxfordSessionOptions = {}, browser = existingResearchBrowser(root),
): Promise<ForgetOxfordSessionResult> {
  const inspect = () => inspectResearchProfile(root, options.env, options.home);
  const warmForget = (engine: ResearchBrowser) => withProfileConflict(() => engine.runWithClosedProfile(async () => {
    const { dir, state } = await inspect();
    if (state !== "marked") return;
    await waitColdForget(dir);
    await forgetProfile(dir);
  }));

  if (browser) return warmForget(browser);
  const { dir, state } = await inspect();
  const started = existingResearchBrowser(root);
  if (started) return warmForget(started);
  if (state !== "marked") return { ok: true };
  const pending = waitColdForget(dir).then(() => withProfileConflict(() => forgetProfile(dir)));
  coldForgets.set(dir, pending);
  try { return await pending; }
  finally { if (coldForgets.get(dir) === pending) coldForgets.delete(dir); }
}

export async function isOxfordSessionBusy(root: string, options: OxfordSessionOptions = {}): Promise<boolean> {
  const { dir } = await inspectResearchProfile(root, options.env, options.home);
  return existingResearchBrowser(root)?.isIdle() === false || coldForgets.has(dir);
}

export async function getOxfordSessionView(root: string, options: OxfordSessionOptions = {}): Promise<OxfordSessionView> {
  const view = await readOxfordSession(root, options);
  return { ...view, busy: await isOxfordSessionBusy(root, options) };
}

export async function updateOxfordAgeLimit(root: string, maxAgeDays: number, options: OxfordSessionOptions = {}): Promise<OxfordSessionView> {
  await setOxfordAgeLimit(root, maxAgeDays, options);
  return getOxfordSessionView(root, options);
}
