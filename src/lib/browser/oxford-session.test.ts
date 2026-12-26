import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { formatSessionAge, MS_PER_DAY } from "./oxford-session-types";
import { oxfordScrubReason, readOxfordSession, recordSignInCompleted, recordSignInRequested, scrubOxfordSession, setOxfordAgeLimit } from "./oxford-session";
import { PROFILE_MARKER, researchProfileDir } from "./profile";

const policyFile = ".manuscript-oxford-policy.json";
const journalFile = ".manuscript-oxford-session.json";
const time = Date.parse("2026-12-01T12:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();
let folder: string;
let root: string;
let profile: string;
let env: Record<string, string>;

beforeEach(async () => {
  folder = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "oxford-session-test-")));
  root = path.join(folder, "repo");
  profile = path.join(folder, "profile");
  env = { MANUSCRIPT_RESEARCH_PROFILE: profile };
  await fs.mkdir(root);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(folder, { recursive: true, force: true });
});

const prepare = () => researchProfileDir(root, env, folder);
const read = (now = time) => readOxfordSession(root, { env, home: folder, now: () => now });
const sidecar = (name: string) => path.join(profile, name);
const json = async (name: string) => JSON.parse(await fs.readFile(sidecar(name), "utf8"));
const signIn = async (at: number) => {
  await recordSignInRequested(profile, iso(at - 1000));
  await recordSignInCompleted(profile, iso(at));
};

it("reads defaults without initialising a profile and treats old cookie files as unproven", async () => {
  expect(await read()).toEqual({ configured: false, session: { kind: "none" }, maxAgeDays: 7, timeMachine: "unknown", busy: false });
  await expect(fs.stat(profile)).rejects.toHaveProperty("code", "ENOENT");
  await prepare();
  expect((await read()).session).toEqual({ kind: "none" });
  expect(await oxfordScrubReason(profile, time)).toBeNull();
  await fs.mkdir(sidecar("Default/Network"));
  await fs.writeFile(sidecar("Default/Network/Cookies"), "legacy");
  expect((await read()).session).toEqual({ kind: "unrecorded" });
  expect(await oxfordScrubReason(profile, time)).toBe("age");
  await scrubOxfordSession(profile, "age");
  await expect(fs.lstat(sidecar("Default/Network/Cookies"))).rejects.toHaveProperty("code", "ENOENT");
});

it("installs complete private policy and journal records by rename, then removes staging files", async () => {
  await setOxfordAgeLimit(root, 3, { env, home: folder });
  await recordSignInRequested(profile, iso(time));
  const rename = fs.rename.bind(fs);
  const staged: unknown[] = [];
  vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
    const name = path.basename(to.toString());
    if (name === policyFile || name === journalFile) {
      expect((await fs.stat(from)).mode & 0o777).toBe(0o600);
      staged.push([await json(name), JSON.parse(await fs.readFile(from, "utf8"))]);
    }
    await rename(from, to);
  });
  await setOxfordAgeLimit(root, 14, { env, home: folder });
  await recordSignInCompleted(profile, iso(time + 1000));
  expect(staged).toEqual([
    [{ version: 1, maxAgeDays: 3 }, { version: 1, maxAgeDays: 14 }],
    [
      { version: 1, kind: "history", previous: [], current: { requestedAt: iso(time), signedInAt: null, reuseFrom: null } },
      { version: 1, kind: "history", previous: [], current: { requestedAt: iso(time), signedInAt: iso(time + 1000), reuseFrom: iso(time + 1000) } },
    ],
  ]);
  for (const name of [policyFile, journalFile]) expect((await fs.stat(sidecar(name))).mode & 0o777).toBe(0o600);
  expect((await fs.readdir(profile)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
});

it("preserves the original reuse anchor after a quiet sign-in and expires exactly at the deadline", async () => {
  await prepare();
  await signIn(time);
  await signIn(time + 2 * MS_PER_DAY);
  const expiry = time + 7 * MS_PER_DAY;
  const dates = { signedInAt: iso(time + 2 * MS_PER_DAY), reuseFrom: iso(time), expiresAt: iso(expiry) };
  expect((await read(expiry - 1)).session).toEqual({ kind: "recorded", ...dates });
  expect((await read(expiry)).session).toEqual({ kind: "expired", ...dates });
  expect(await oxfordScrubReason(profile, expiry)).toBe("age");
  expect((await read(time - 60_001)).session).toEqual({ kind: "unrecorded" });
  expect((await read(time - 60_000)).session.kind).toBe("recorded");
  await scrubOxfordSession(profile, "age");
  await setOxfordAgeLimit(root, 90, { env, home: folder });
  expect((await read(expiry)).session).toEqual({ kind: "none" });
  expect(await oxfordScrubReason(profile, expiry)).toBeNull();
  expect(await json(journalFile)).toMatchObject({ current: null, previous: [
    { requestedAt: iso(time - 1000), signedInAt: iso(time) },
    { requestedAt: iso(time + 2 * MS_PER_DAY - 1000), signedInAt: iso(time + 2 * MS_PER_DAY) },
  ] });
});

it("keeps only the latest 63 archived attempts, including incomplete requests", async () => {
  await prepare();
  for (let i = 0; i < 65; i++) await recordSignInRequested(profile, iso(time + i * 1000));
  expect(await json(journalFile)).toEqual({
    version: 1, kind: "history",
    previous: Array.from({ length: 63 }, (_, i) => ({ requestedAt: iso(time + (i + 1) * 1000), signedInAt: null })),
    current: { requestedAt: iso(time + 64_000), signedInAt: null, reuseFrom: null },
  });
  expect(await oxfordScrubReason(profile, time)).toBe("age");
});

it.each([policyFile, journalFile])("refuses a symlink for %s without reading or overwriting its target", async (name) => {
  await prepare();
  const outside = path.join(folder, "outside.json");
  await fs.writeFile(outside, "preserve me");
  await fs.symlink(outside, sidecar(name));
  if (name === policyFile) {
    expect(await read()).toMatchObject({ maxAgeDays: null, session: { kind: "none" } });
    await expect(oxfordScrubReason(profile, time)).rejects.toThrow("age limit is unreadable");
  } else await expect(read()).rejects.toThrow("must be regular files");
  await expect(name === policyFile ? setOxfordAgeLimit(root, 3, { env, home: folder }) : scrubOxfordSession(profile, "forget"))
    .rejects.toThrow("must be regular files");
  expect(await fs.readFile(outside, "utf8")).toBe("preserve me");
  expect((await fs.lstat(sidecar(name))).isSymbolicLink()).toBe(true);
});

it("fails closed on oversized or invalid records and accepts an explicit valid repair", async () => {
  await prepare();
  await fs.writeFile(sidecar(journalFile), " ".repeat(32 * 1024 + 1));
  expect(await oxfordScrubReason(profile, time)).toBe("age");
  await fs.writeFile(sidecar(journalFile), JSON.stringify({ version: 1, kind: "forgetting", extra: true }));
  expect((await read()).session).toEqual({ kind: "unrecorded" });
  await fs.writeFile(sidecar(policyFile), JSON.stringify({ version: 2, maxAgeDays: 3 }));
  expect(await read()).toMatchObject({ maxAgeDays: null, session: { kind: "unrecorded" } });
  await expect(oxfordScrubReason(profile, time)).rejects.toThrow("age limit is unreadable");
  await setOxfordAgeLimit(root, 14, { env, home: folder });
  expect((await read()).maxAgeDays).toBe(14);
  await scrubOxfordSession(profile, "forget");
  expect((await read()).session).toEqual({ kind: "none" });
});

it("retries an interrupted age scrub before permitting library reuse and archives the attempt once", async () => {
  await prepare();
  await signIn(time);
  const expiry = time + 7 * MS_PER_DAY;
  const previous = [{ requestedAt: iso(time - 1000), signedInAt: iso(time) }];
  const stores = ["IndexedDB", "Service Worker", "SharedStorage", "SharedStorage-wal", "SharedStorage-shm", "SharedStorage-journal", "File System", "WebStorage"];
  for (const store of stores) await fs.mkdir(sidecar(`Default/${store}`));
  await fs.mkdir(sidecar("Default/Cookies"));
  await expect(scrubOxfordSession(profile, "age")).rejects.toThrow();
  expect(await json(journalFile)).toEqual({ version: 1, kind: "scrubbing", previous });
  expect((await read(expiry)).session).toEqual({ kind: "unrecorded" });
  await setOxfordAgeLimit(root, 90, { env, home: folder });
  expect(await oxfordScrubReason(profile, expiry)).toBe("age");
  await fs.rmdir(sidecar("Default/Cookies"));
  await scrubOxfordSession(profile, "age");
  for (const store of stores) await expect(fs.lstat(sidecar(`Default/${store}`))).rejects.toHaveProperty("code", "ENOENT");
  expect(await json(journalFile)).toEqual({ version: 1, kind: "history", previous, current: null });
  expect((await read(expiry)).session).toEqual({ kind: "none" });
  expect(await oxfordScrubReason(profile, expiry)).toBeNull();
});

it("keeps a durable Forget marker after an incomplete scrub and still removes every remaining entry", async () => {
  await setOxfordAgeLimit(root, 3, { env, home: folder });
  await signIn(time);
  const prefs = await fs.readFile(sidecar("Default/Preferences"), "utf8");
  await fs.mkdir(sidecar("Default/Network"));
  await fs.mkdir(sidecar("Default/Cookies"));
  await fs.writeFile(sidecar("Default/Cookies/unexpected"), "keep");
  const named = ["Cookies", "Device Bound Sessions"].flatMap((name) => ["", "-journal", "-wal", "-shm"].map((suffix) => name + suffix));
  const databases = ["Default", "Default/Network"].flatMap((dir) => named.map((name) => `${dir}/${name}`)).filter((name) => name !== "Default/Cookies");
  const records = [...databases, "Default/Login Data", "Default/Login Data For Account-wal", "Default/Last Tabs", "Default/Sessions_Encrypted",
    ".manuscript-oxford-session.json.01234567-0123-4123-8123-0123456789ab.tmp"];
  for (const file of records) await fs.writeFile(sidecar(file), "remove");
  const stores = ["Local Storage", "Session Storage", "Sessions", "IndexedDB", "Service Worker"];
  for (const store of stores) {
    await fs.mkdir(sidecar(`Default/${store}`));
    await fs.writeFile(sidecar(`Default/${store}/record`), "remove");
  }
  const strayDir = ".manuscript-oxford-session.json.aaaaaaab-0123-4123-8123-0123456789ab.tmp";
  await fs.mkdir(sidecar(strayDir));
  const strayLink = ".manuscript-oxford-session.json.aaaaaaac-0123-4123-8123-0123456789ab.tmp";
  await fs.symlink(sidecar(strayDir), sidecar(strayLink));
  await fs.writeFile(sidecar("Default/History"), "preserve");
  await expect(scrubOxfordSession(profile, "forget")).rejects.toThrow();
  expect(await json(journalFile)).toEqual({ version: 1, kind: "forgetting" });
  expect((await read()).session).toEqual({ kind: "forgetting" });
  expect(await oxfordScrubReason(profile, time)).toBe("forget");
  for (const file of [records[0], "Default/Network/Cookies", ...stores.map((store) => `Default/${store}`)]) {
    await expect(fs.lstat(sidecar(file))).rejects.toHaveProperty("code", "ENOENT");
  }
  expect(await fs.readFile(sidecar("Default/Cookies/unexpected"), "utf8")).toBe("keep");
  await fs.rm(sidecar("Default/Cookies"), { recursive: true });
  await scrubOxfordSession(profile, "forget");
  await scrubOxfordSession(profile, "forget");
  for (const file of [...records, journalFile, strayLink]) await expect(fs.lstat(sidecar(file))).rejects.toHaveProperty("code", "ENOENT");
  expect((await fs.lstat(sidecar(strayDir))).isDirectory()).toBe(true);
  expect(await fs.readFile(sidecar("Default/Preferences"), "utf8")).toBe(prefs);
  expect(await fs.readFile(sidecar("Default/History"), "utf8")).toBe("preserve");
  expect((await fs.stat(sidecar(PROFILE_MARKER))).isFile()).toBe(true);
  expect(await read()).toMatchObject({ session: { kind: "none" }, maxAgeDays: 3 });
});

it("unlinks leaf symlinks but never descends through Default or Network links", async () => {
  await prepare();
  const outside = path.join(folder, "personal");
  await fs.mkdir(outside);
  const cookie = path.join(outside, "Cookies");
  await fs.writeFile(cookie, "private data");
  await fs.symlink(outside, sidecar("Default/Network"));
  await fs.symlink(outside, sidecar("Default/Local Storage"));
  await fs.symlink(cookie, sidecar("Default/Cookies"));
  await scrubOxfordSession(profile, "forget");
  expect(await fs.readdir(sidecar("Default"))).toEqual(["Network", "Preferences"]);
  await fs.rm(sidecar("Default"), { recursive: true });
  await fs.symlink(outside, sidecar("Default"));
  await scrubOxfordSession(profile, "forget");
  expect(await fs.readFile(cookie, "utf8")).toBe("private data");
});

it("formats the session age in whole minutes, hours or days", () => {
  expect(formatSessionAge(iso(time), time + 59_999)).toBe("Signed in just now");
  expect(formatSessionAge(iso(time), time + 60_000)).toBe("Signed in 1 minute ago");
  expect(formatSessionAge(iso(time), time + 3 * 60 * 60_000)).toBe("Signed in 3 hours ago");
  expect(formatSessionAge(iso(time), time + 2 * MS_PER_DAY)).toBe("Signed in 2 days ago");
});
