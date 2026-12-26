import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { libraryProxyConfigured } from "../net/host-policy";
import { errorCode } from "./lifecycle";
import { DEFAULT_MAX_AGE_DAYS, MS_PER_DAY, patchOxfordSessionSchema, type ForgetOxfordSessionResult, type OxfordSessionStatus, type OxfordSessionView } from "./oxford-session-types";
import { clearSessionData, hasSessionCookies } from "./password-store.mjs";
import { inspectResearchProfile, researchProfileDir, timeMachineStatus } from "./profile";
import { BrowserRefusal } from "./refusal";

const POLICY_FILE = ".manuscript-oxford-policy.json";
const SESSION_FILE = ".manuscript-oxford-session.json";
const FILE_LIMIT = 32 * 1024;
const HISTORY_LIMIT = 63;
const sessionTemp = /^\.manuscript-oxford-session\.json\.[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\.tmp$/;
const timestamp = z.iso.datetime({ precision: 3 });
const attemptSchema = z.strictObject({ requestedAt: timestamp, signedInAt: timestamp.nullable() });
const currentSchema = attemptSchema.extend({ reuseFrom: timestamp.nullable() });
const journalSchema = z.discriminatedUnion("kind", [
  z.strictObject({ version: z.literal(1), kind: z.literal("history"), previous: z.array(attemptSchema).max(HISTORY_LIMIT), current: currentSchema.nullable() }),
  z.strictObject({ version: z.literal(1), kind: z.literal("scrubbing"), previous: z.array(attemptSchema).max(HISTORY_LIMIT) }),
  z.strictObject({ version: z.literal(1), kind: z.literal("forgetting") }),
]);
const policySchema = patchOxfordSessionSchema.extend({ version: z.literal(1) });
type Journal = z.infer<typeof journalSchema>;
type History = Extract<Journal, { kind: "history" }>;
type Policy = z.infer<typeof policySchema>;

export interface OxfordSessionOptions {
  env?: Record<string, string | undefined>;
  home?: string;
  now?: () => number;
}

type Assessment = { session: OxfordSessionStatus; needsScrub: boolean };
const invalid = Symbol("invalid library session data");
const emptyHistory: History = { version: 1, kind: "history", previous: [], current: null };

async function checkFile(file: string): Promise<void> {
  const stat = await fs.lstat(file).catch((error: unknown) => {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  });
  if (stat && !stat.isFile()) throw new BrowserRefusal("Library session records must be regular files.");
}

async function readRecord<S extends z.ZodType>(file: string, schema: S): Promise<z.infer<S> | typeof invalid | null> {
  await checkFile(file);
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch((error: unknown) => {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  });
  if (!handle) return null;
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new BrowserRefusal("Library session records must be regular files.");
    if (stat.size > FILE_LIMIT) return invalid;
    const buffer = Buffer.alloc(FILE_LIMIT + 1);
    let size = 0;
    while (size <= FILE_LIMIT) {
      const { bytesRead } = await handle.read(buffer, size, buffer.length - size, size);
      if (bytesRead === 0) break;
      size += bytesRead;
    }
    if (size > FILE_LIMIT) return invalid;
    try {
      const parsed = schema.safeParse(JSON.parse(buffer.toString("utf8", 0, size)));
      return parsed.success ? parsed.data : invalid;
    } catch { return invalid; }
  } finally { await handle.close(); }
}

async function syncDirectory(dir: string): Promise<void> {
  const folder = await fs.open(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { await folder.sync(); }
  finally { await folder.close(); }
}

async function writeRecord(profile: string, name: string, value: Journal | Policy): Promise<void> {
  const file = path.join(profile, name);
  await checkFile(file);
  const temp = `${file}.${randomUUID()}.tmp`;
  const handle = await fs.open(temp, "wx", 0o600);
  try {
    try {
      await handle.writeFile(JSON.stringify(value));
      await handle.sync();
    } finally { await handle.close(); }
    await fs.rename(temp, file);
    await syncDirectory(profile);
  } finally { await fs.rm(temp, { force: true }); }
}

const readJournal = (profile: string) => readRecord(path.join(profile, SESSION_FILE), journalSchema);

async function readPolicy(profile: string): Promise<Policy | null> {
  try {
    const policy = await readRecord(path.join(profile, POLICY_FILE), policySchema);
    return policy === invalid ? null : policy ?? { version: 1, maxAgeDays: DEFAULT_MAX_AGE_DAYS };
  } catch { return null; }
}

function assessOxfordSession(
  journal: Awaited<ReturnType<typeof readJournal>>, policy: Policy | null, nowMs: number, hasCookies = false,
): Assessment {
  if (journal === null && !hasCookies) return { session: { kind: "none" }, needsScrub: false };
  if (journal && journal !== invalid) {
    if (journal.kind === "forgetting") return { session: { kind: "forgetting" }, needsScrub: true };
    if (journal.kind === "scrubbing") return { session: { kind: "unrecorded" }, needsScrub: true };
    const { current } = journal;
    if (policy && current === null && !hasCookies) return { session: { kind: "none" }, needsScrub: false };
    if (policy && current?.signedInAt && current.reuseFrom && Date.parse(current.reuseFrom) <= nowMs + 60_000) {
      const expiry = Date.parse(current.reuseFrom) + policy.maxAgeDays * MS_PER_DAY;
      const expired = nowMs >= expiry;
      return {
        session: {
          kind: expired ? "expired" : "recorded",
          signedInAt: current.signedInAt,
          reuseFrom: current.reuseFrom,
          expiresAt: new Date(expiry).toISOString(),
        },
        needsScrub: expired,
      };
    }
  }
  return { session: { kind: "unrecorded" }, needsScrub: true };
}

async function readAssessment(profile: string, policy: Policy | null, nowMs: number): Promise<Assessment> {
  const journal = await readJournal(profile);
  const checkCookies = journal === null || (journal !== invalid && journal.kind === "history" && journal.current === null);
  return assessOxfordSession(journal, policy, nowMs, checkCookies && await hasSessionCookies(profile));
}

export async function oxfordScrubReason(profile: string, nowMs: number): Promise<"forget" | "age" | null> {
  const policy = await readPolicy(profile);
  if (!policy) throw new BrowserRefusal("The library session age limit is unreadable. Save a new age limit in the desk.");
  const { session, needsScrub } = await readAssessment(profile, policy, nowMs);
  return session.kind === "forgetting" ? "forget" : needsScrub ? "age" : null;
}

function archive({ previous, current }: History): History["previous"] {
  return current
    ? [...previous, { requestedAt: current.requestedAt, signedInAt: current.signedInAt }].slice(-HISTORY_LIMIT)
    : previous;
}

export async function recordSignInRequested(profile: string, atIso: string): Promise<void> {
  const journal = await readJournal(profile);
  if (journal === invalid || (journal && journal.kind !== "history")) throw new BrowserRefusal("The library session record must be cleared before sign-in.");
  const history = journal ?? emptyHistory;
  const next: History = {
    ...history,
    previous: archive(history),
    current: { requestedAt: timestamp.parse(atIso), signedInAt: null, reuseFrom: history.current?.reuseFrom ?? null },
  };
  await writeRecord(profile, SESSION_FILE, next);
}

export async function recordSignInCompleted(profile: string, atIso: string): Promise<void> {
  const journal = await readJournal(profile);
  if (!journal || journal === invalid || journal.kind !== "history" || !journal.current) {
    throw new BrowserRefusal("The library sign-in request could not be found.");
  }
  if (journal.current.signedInAt !== null) return;
  const signedInAt = timestamp.parse(atIso);
  const current = { ...journal.current, signedInAt, reuseFrom: journal.current.reuseFrom ?? signedInAt };
  await writeRecord(profile, SESSION_FILE, { ...journal, current });
}

export async function scrubOxfordSession(profile: string, reason: "forget" | "age"): Promise<void> {
  if (reason === "age") {
    const journal = await readJournal(profile);
    const existing = journal === invalid ? null : journal;
    if (existing?.kind === "forgetting") return scrubOxfordSession(profile, "forget");
    const previous = existing?.kind === "scrubbing" ? existing.previous : archive(existing ?? emptyHistory);
    await writeRecord(profile, SESSION_FILE, { version: 1, kind: "scrubbing", previous });
    await clearSessionData(profile);
    await writeRecord(profile, SESSION_FILE, { version: 1, kind: "history", previous, current: null });
    return;
  }
  await writeRecord(profile, SESSION_FILE, { version: 1, kind: "forgetting" });
  await clearSessionData(profile);
  for (const entry of await fs.readdir(profile, { withFileTypes: true })) {
    if (sessionTemp.test(entry.name) && (entry.isFile() || entry.isSymbolicLink())) {
      await fs.rm(path.join(profile, entry.name), { force: true });
    }
  }
  await fs.rm(path.join(profile, SESSION_FILE), { force: true });
  await syncDirectory(profile);
}

export async function readOxfordSession(root: string, options: OxfordSessionOptions = {}): Promise<OxfordSessionView> {
  const configured = libraryProxyConfigured(options.env);
  const { dir, state } = await inspectResearchProfile(root, options.env, options.home);
  if (state !== "marked") return { configured, session: { kind: "none" }, maxAgeDays: DEFAULT_MAX_AGE_DAYS, timeMachine: "unknown", busy: false };
  const [policy, timeMachine] = await Promise.all([
    readPolicy(dir), timeMachineStatus(dir),
  ]);
  const { session } = await readAssessment(dir, policy, (options.now ?? Date.now)());
  return { configured, session, maxAgeDays: policy?.maxAgeDays ?? null, timeMachine, busy: false };
}

const policyWritesKey = Symbol.for("manuscript.research-browser.policy-writes");
const coldForgetsKey = Symbol.for("manuscript.research-browser.cold-forgets");
const shared = globalThis as typeof globalThis & {
  [policyWritesKey]?: Map<string, Promise<void>>;
  [coldForgetsKey]?: Map<string, Promise<ForgetOxfordSessionResult>>;
};
const policyWrites = shared[policyWritesKey] ??= new Map();
export const coldForgets = shared[coldForgetsKey] ??= new Map();

export async function waitColdForget(profile: string): Promise<void> {
  await coldForgets.get(profile)?.catch(() => {});
}

export async function setOxfordAgeLimit(root: string, maxAgeDays: number, options: OxfordSessionOptions = {}): Promise<void> {
  const value = policySchema.parse({ version: 1, maxAgeDays });
  const profile = await researchProfileDir(root, options.env, options.home);
  const pending = (policyWrites.get(profile) ?? Promise.resolve()).catch(() => {}).then(() => writeRecord(profile, POLICY_FILE, value));
  policyWrites.set(profile, pending);
  try { await pending; }
  finally { if (policyWrites.get(profile) === pending) policyWrites.delete(profile); }
}
