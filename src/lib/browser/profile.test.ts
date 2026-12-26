import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PASSWORD_STORE, removePasswordStore, removeSessionRestoreFiles } from "./password-store.mjs";
import { inspectResearchProfile, keepSavingOff, PROFILE_MARKER, researchProfileDir, timeMachineStatus } from "./profile";

let folder: string;
let root: string;
beforeEach(async () => { folder = await fs.mkdtemp(path.join(os.tmpdir(), "research-profile-test-")); root = path.join(folder, "repo"); await fs.mkdir(root); });
afterEach(async () => { await fs.rm(folder, { recursive: true, force: true }); });
const at = (dir: string) => researchProfileDir(root, { MANUSCRIPT_RESEARCH_PROFILE: dir }, folder);

it("inspects each state without creating directories, changing modes or rewriting preferences", async () => {
  const dir = path.join(await fs.realpath(folder), "inspect");
  const inspect = () => inspectResearchProfile(root, { MANUSCRIPT_RESEARCH_PROFILE: dir }, folder);
  expect(await inspect()).toEqual({ dir, state: "absent" });
  await expect(fs.lstat(dir)).rejects.toHaveProperty("code", "ENOENT");
  await fs.mkdir(dir, { mode: 0o755 });
  await fs.chmod(dir, 0o755);
  expect(await inspect()).toEqual({ dir, state: "uninitialized" });
  expect(await fs.readdir(dir)).toEqual([]);
  expect((await fs.stat(dir)).mode & 0o777).toBe(0o755);
  await fs.symlink(root, path.join(dir, PROFILE_MARKER));
  await expect(inspect()).rejects.toThrow("marker must be a regular file");
  await fs.unlink(path.join(dir, PROFILE_MARKER));
  await at(dir);
  await fs.chmod(dir, 0o755);
  const before = await tree(dir);
  expect(await inspect()).toEqual({ dir, state: "marked" });
  expect(await tree(dir)).toEqual(before);
  expect((await fs.stat(dir)).mode & 0o777).toBe(0o755);
});

it.skipIf(process.platform !== "darwin")("applies a sticky Time Machine exclusion to a disposable profile on preparation", async () => {
  const dir = await at(path.join(folder, "excluded"));
  const run = promisify(execFile);
  const attr = "com.apple.metadata:com_apple_backup_excludeItem";
  const { stdout } = await run("/usr/bin/xattr", ["-px", attr, dir]);
  expect(stdout.replace(/\s/g, "").toLowerCase()).toContain("636f6d2e6170706c652e6261636b757064");
  expect(await timeMachineStatus(dir)).toBe("excluded");
  await at(dir);
  expect(await timeMachineStatus(dir)).toBe("excluded");
}, 15_000);

it("reads only a successful, anchored Time Machine result on macOS", async () => {
  const platform = vi.spyOn(process, "platform", "get");
  const exec = vi.fn(async () => ({ stdout: `[Excluded]  ${folder}\n` }));
  try {
    platform.mockReturnValue("linux");
    expect(await timeMachineStatus(folder, exec)).toBe("unknown");
    expect(exec).not.toHaveBeenCalled();
    platform.mockReturnValue("darwin");
    expect(await timeMachineStatus(path.join(folder, "missing"), exec)).toBe("unknown");
    expect(exec).not.toHaveBeenCalled();
    expect(await timeMachineStatus(folder, exec)).toBe("excluded");
    expect(exec).toHaveBeenCalledWith("/usr/bin/tmutil", ["isexcluded", folder], expect.objectContaining({
      timeout: 5000, maxBuffer: 65536, env: expect.objectContaining({ LC_ALL: "C" }),
    }));
    exec.mockResolvedValueOnce({ stdout: `[Included] ${folder}\n` });
    expect(await timeMachineStatus(folder, exec)).toBe("included");
    exec.mockResolvedValueOnce({ stdout: `prefix [Excluded] ${folder}\n` });
    expect(await timeMachineStatus(folder, exec)).toBe("unknown");
    exec.mockRejectedValueOnce(new Error("timed out"));
    expect(await timeMachineStatus(folder, exec)).toBe("unknown");
  } finally { platform.mockRestore(); }
});

it("seeds a private dedicated profile once and keeps later author preferences", async () => {
  const dir = await researchProfileDir(root, {}, folder);
  expect(dir).toBe(path.join(await fs.realpath(folder), "Library/Application Support/Manuscript/research-browser"));
  expect((await fs.stat(dir)).mode & 0o777).toBe(0o700);
  const prefs = path.join(dir, "Default/Preferences");
  expect(JSON.parse(await fs.readFile(prefs, "utf8"))).toMatchObject({ plugins: { always_open_pdf_externally: true }, credentials_enable_service: false, credentials_enable_autosignin: false, profile: { password_manager_enabled: false }, autofill: { profile_enabled: false, credit_card_enabled: false }, sync: { requested: false } });
  await fs.writeFile(prefs, '{"author":"kept"}');
  await fs.writeFile(path.join(dir, "Local State"), "{}");
  expect(await at(dir)).toBe(dir);
  expect(await fs.readFile(prefs, "utf8")).toBe('{"author":"kept"}');
});

it("blocks pop-ups in a new profile and keeps the pop-up setting of a seed-only profile", async () => {
  const popups = async (dir: string) => JSON.parse(await fs.readFile(path.join(dir, "Default/Preferences"), "utf8")).profile.default_content_setting_values.popups;
  expect(await popups(await researchProfileDir(root, {}, folder))).toBe(2);
  const seeded = path.join(await fs.realpath(folder), "seeded");
  await fs.mkdir(path.join(seeded, "Default"), { recursive: true });
  await fs.writeFile(path.join(seeded, "Default/Preferences"), JSON.stringify({ profile: { default_content_setting_values: { popups: 1 } } }));
  expect(await at(seeded)).toBe(seeded);
  expect(await popups(seeded)).toBe(1);
});

it("refuses repository paths, aliases into the repository, and personal profiles", async () => {
  const alias = path.join(folder, "alias"); await fs.symlink(root, alias);
  for (const dir of [root, path.join(root, "new/profile"), path.join(alias, "new"), ...["Google/Chrome", "Google/Chrome Canary", "Chromium"].map((name) => path.join(folder, "Library/Application Support", name, "Default"))]) {
    await expect(at(dir)).rejects.toThrow(/repository|personal/);
  }
  await expect(at("relative")).rejects.toThrow("absolute");
});

it("refuses Local State without its marker before changing anything", async () => {
  const dir = path.join(folder, "existing"); await fs.mkdir(dir);
  await fs.writeFile(path.join(dir, "Local State"), "author state");
  await expect(at(dir)).rejects.toThrow("unmarked");
  expect(await fs.readdir(dir)).toEqual(["Local State"]);
  await fs.writeFile(path.join(dir, PROFILE_MARKER), "marker");
  expect(await at(dir)).toBe(await fs.realpath(dir));
});

it("refuses a personal Chrome folder moved behind a symlink and preference-file aliases", async () => {
  const relocated = path.join(folder, "relocated"); await fs.mkdir(relocated);
  const google = path.join(folder, "Library/Application Support/Google"); await fs.mkdir(google, { recursive: true });
  await fs.symlink(relocated, path.join(google, "Chrome Beta"));
  await expect(at(path.join(relocated, "research"))).rejects.toThrow("personal");
  const candidate = path.join(folder, "candidate"); await fs.mkdir(candidate);
  await fs.symlink(relocated, path.join(candidate, "Default"));
  await expect(at(candidate)).rejects.toThrow("symbolic links");
  expect(await fs.readdir(relocated)).toEqual([]);
});

// Each entry carries its mode and its content, or a link's target, so a refusal that rewrote a file in place is seen too; a file the test made unreadable is read after a chmod and set back.
async function tree(top: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await fs.readdir(top, { recursive: true, withFileTypes: true })) {
    const file = path.join(entry.parentPath, entry.name);
    const mode = (await fs.lstat(file)).mode & 0o777;
    let content = "";
    if (entry.isSymbolicLink()) content = `-> ${await fs.readlink(file)}`;
    else if (entry.isFile()) {
      await fs.chmod(file, mode | 0o400);
      content = createHash("sha256").update(await fs.readFile(file)).digest("hex");
      await fs.chmod(file, mode);
    }
    out.push(`${path.relative(top, file)} ${mode.toString(8)} ${content}`);
  }
  return out.sort();
}

it("refuses a folder that holds the repository, the home folder, Application Support or a browser profile, before changing anything", async () => {
  const home = path.join(folder, "home"), support = path.join(home, "Library/Application Support");
  const work = path.join(folder, "work"), repo = path.join(work, "repo");
  for (const dir of [repo, path.join(support, "Google/Chrome/Default"), path.join(support, "Manuscript"), path.join(home, ".config/google-chrome/Default"),
    path.join(home, ".config/BraveSoftware/Brave-Browser"), path.join(support, "Microsoft Edge Beta"), path.join(home, "Documents")]) await fs.mkdir(dir, { recursive: true, mode: 0o755 });
  await fs.writeFile(path.join(support, "Manuscript/workspaces.json"), "{}");
  await fs.writeFile(path.join(home, "Documents/draft.txt"), "draft");
  const before = await tree(folder);
  for (const [dir, reason] of [
    [work, "repository"], [folder, "repository"], [home, "home folder"], [path.join(home, "Library"), "home folder"], [support, "home folder"],
    [path.join(support, "Google"), "personal"], [path.join(home, ".config"), "personal"], [path.join(home, ".config/google-chrome"), "personal"],
    [path.join(home, ".config/google-chrome-beta/Default"), "personal"], [path.join(home, ".config/chromium/Default"), "personal"],
    [path.join(home, ".config/BraveSoftware/Brave-Browser/Default"), "personal"], [path.join(support, "Microsoft Edge Beta"), "personal"],
    [path.join(support, "Vivaldi/Default"), "personal"], [path.join(home, "Documents"), "unmarked"], [path.join(support, "Manuscript"), "unmarked"],
  ] as const) {
    await expect(researchProfileDir(repo, { MANUSCRIPT_RESEARCH_PROFILE: dir }, home), dir).rejects.toThrow(reason);
  }
  expect(await tree(folder)).toEqual(before);
});

it("accepts only a missing, empty, marked or seed-only folder", async () => {
  const seeded = path.join(folder, "seeded"); await fs.mkdir(path.join(seeded, "Default"), { recursive: true });
  await fs.writeFile(path.join(seeded, "Default/Preferences"), '{"author":"kept","credentials_enable_service":true}');
  expect(await at(seeded)).toBe(await fs.realpath(seeded));
  expect(await fs.readdir(seeded)).toContain(PROFILE_MARKER);
  expect(JSON.parse(await fs.readFile(path.join(seeded, "Default/Preferences"), "utf8"))).toMatchObject({ author: "kept", credentials_enable_service: false, credentials_enable_autosignin: false });
  const empty = path.join(folder, "empty"); await fs.mkdir(empty, { mode: 0o755 });
  expect(await at(empty)).toBe(await fs.realpath(empty));
  expect((await fs.stat(empty)).mode & 0o777).toBe(0o700);
  for (const [name, files] of [["cookies", ["Default/Preferences", "Default/Cookies"]], ["state", ["Local State"]], ["stray", ["notes.txt"]], ["nested", ["Default/Sub/x"]]] as const) {
    const dir = path.join(folder, name);
    for (const file of files) { await fs.mkdir(path.dirname(path.join(dir, file)), { recursive: true, mode: 0o755 }); await fs.writeFile(path.join(dir, file), "x"); }
    const before = await tree(dir);
    await expect(at(dir), name).rejects.toThrow("unmarked");
    expect(await tree(dir)).toEqual(before);
    expect((await fs.stat(dir)).mode & 0o777).toBe(0o755);
  }
  const outside = path.join(folder, "outside.json"); await fs.writeFile(outside, '{"keep":1}');
  const seeds: [string, (file: string) => Promise<unknown>][] = [["linked", (file) => fs.symlink(outside, file)], ["folder", (file) => fs.mkdir(file, { mode: 0o755 })]];
  for (const [name, make] of seeds) {
    const dir = path.join(folder, name); await fs.mkdir(path.join(dir, "Default"), { recursive: true, mode: 0o755 });
    await make(path.join(dir, "Default/Preferences"));
    const before = await tree(dir);
    await expect(at(dir), name).rejects.toThrow("Research profile preferences must be a regular file.");
    expect(await tree(dir)).toEqual(before);
    expect((await fs.stat(dir)).mode & 0o777).toBe(0o755);
  }
  expect(await fs.readFile(outside, "utf8")).toBe('{"keep":1}');
});

it("refuses a missing folder whose name differs from a browser folder only in case or a long s, before changing anything", async () => {
  const home = path.join(folder, "home"), support = path.join(home, "Library/Application Support"), repo = path.join(folder, "work/repo");
  await fs.mkdir(support, { recursive: true }); await fs.mkdir(path.join(home, ".config")); await fs.mkdir(repo, { recursive: true });
  const before = await tree(folder);
  for (const dir of [path.join(support, "chromium"), path.join(support, "CHROMIUM/Default"), path.join(support, "bravesoftware/Brave-Browser"),
    path.join(support, "Braveſoftware"), path.join(support, "Microsoft edge"), path.join(support, "google/chrome"), path.join(support, "GOOGLE/Chrome Beta/Default"),
    path.join(support, "vivaldi"), path.join(support, "arc"), path.join(home, ".config/Google-Chrome"), path.join(home, ".config/BRAVESOFTWARE/Brave-Browser")]) {
    await expect(researchProfileDir(repo, { MANUSCRIPT_RESEARCH_PROFILE: dir }, home), dir).rejects.toThrow("personal");
  }
  expect(await tree(folder)).toEqual(before);
});

it("refuses every folder whose name starts with a browser folder's name under that browser's parent, as the README says, and accepts the rest", async () => {
  const home = path.join(folder, "home"), support = path.join(home, "Library/Application Support"), repo = path.join(folder, "work/repo");
  await fs.mkdir(support, { recursive: true }); await fs.mkdir(path.join(home, ".config")); await fs.mkdir(repo, { recursive: true });
  const before = await tree(folder);
  for (const dir of [path.join(support, "ArcGIS/research"), path.join(support, "Archive/x"), path.join(support, "Google/Chromebook/x"),
    path.join(home, ".config/chromium-notes/x"), path.join(home, ".config/vivaldi-tools/x")]) {
    await expect(researchProfileDir(repo, { MANUSCRIPT_RESEARCH_PROFILE: dir }, home), dir).rejects.toThrow("personal");
  }
  expect(await tree(folder)).toEqual(before);
  const real = await fs.realpath(home);
  expect(await researchProfileDir(repo, {}, home)).toBe(path.join(real, "Library/Application Support/Manuscript/research-browser"));
  for (const dir of ["Library/Application Support/ChromeFoo/x", "Library/Application Support/Google/Arc/x", ".config/Arc/x", ".config/ChromeFoo/x"]) {
    expect(await researchProfileDir(repo, { MANUSCRIPT_RESEARCH_PROFILE: path.join(home, dir) }, home), dir).toBe(path.join(real, dir));
  }
});

const CHROME_STORE = ["Login Data", "Login Data-journal", "Login Data For Account", "Login Data For Account-journal"];

it("turns Chrome's password saving, auto sign-in, autofill and autocomplete off at each call, keeps the author's other preferences and removes the password store unread", async () => {
  const dir = await researchProfileDir(root, {}, folder);
  const prefs = path.join(dir, "Default/Preferences");
  await fs.writeFile(prefs, JSON.stringify({ author: "kept", credentials_enable_service: true, credentials_enable_autosignin: true,
    profile: { password_manager_enabled: true, default_content_setting_values: { popups: 1 } }, plugins: { always_open_pdf_externally: false },
    autofill: { profile_enabled: true, credit_card_enabled: true, last_version_deduped: 158 } }), { mode: 0o644 });
  const outside = path.join(folder, "outside-store"); await fs.writeFile(outside, "kept");
  for (const name of CHROME_STORE.slice(0, 3)) await fs.writeFile(path.join(dir, "Default", name), "x", { mode: 0o000 });
  await fs.symlink(outside, path.join(dir, "Default", CHROME_STORE[3]));
  await fs.writeFile(path.join(dir, "Default/Cookies"), "session");
  for (let start = 0; start < 2; start++) {
    await keepSavingOff(dir);
    expect(JSON.parse(await fs.readFile(prefs, "utf8"))).toEqual({ author: "kept", credentials_enable_service: false, credentials_enable_autosignin: false,
      profile: { password_manager_enabled: false, default_content_setting_values: { popups: 1 } }, plugins: { always_open_pdf_externally: false },
      autofill: { profile_enabled: false, credit_card_enabled: false, last_version_deduped: 158 } });
    expect((await fs.stat(prefs)).mode & 0o777).toBe(0o600);
    expect((await fs.readdir(path.join(dir, "Default"))).sort()).toEqual(["Cookies", "Preferences"]);
  }
  expect(await fs.readFile(outside, "utf8")).toBe("kept");
  expect(await fs.readFile(path.join(dir, "Default/Cookies"), "utf8")).toBe("session");
});

const SEED = { credentials_enable_service: false, credentials_enable_autosignin: false, autofill: { profile_enabled: false, credit_card_enabled: false },
  plugins: { always_open_pdf_externally: true }, profile: { password_manager_enabled: false, default_content_setting_values: { popups: 2 } }, sync: { requested: false } };

it("removes Chrome's tab restore files at startup and leaves its cookies", async () => {
  const dir = await at(path.join(folder, "profile"));
  const defaults = path.join(dir, "Default");
  for (const name of ["Sessions", "Sessions_Encrypted"]) {
    await fs.mkdir(path.join(defaults, name));
    await fs.writeFile(path.join(defaults, name, "Session_1"), "tab state");
  }
  for (const name of ["Current Session", "Current Tabs", "Last Session", "Last Tabs"]) await fs.writeFile(path.join(defaults, name), "tab state");
  await fs.writeFile(path.join(defaults, "Cookies"), "session");
  await keepSavingOff(dir);
  expect((await fs.readdir(defaults)).sort()).toEqual(["Cookies", "Preferences"]);
  expect(await fs.readFile(path.join(defaults, "Cookies"), "utf8")).toBe("session");
});

it("removes a linked Sessions entry without following it and leaves a linked Default untouched", async () => {
  const dir = await at(path.join(folder, "profile"));
  const defaults = path.join(dir, "Default"), outside = path.join(folder, "outside");
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, "Sessions"), "kept");
  await fs.symlink(outside, path.join(defaults, "Sessions"));
  await fs.writeFile(path.join(defaults, "Sessions_Encrypted"), "tab state");
  await removeSessionRestoreFiles(dir);
  expect(await fs.readdir(defaults)).toEqual(["Preferences"]);
  expect(await fs.readFile(path.join(outside, "Sessions"), "utf8")).toBe("kept");
  await fs.rm(defaults, { recursive: true });
  await fs.symlink(outside, defaults);
  await removeSessionRestoreFiles(dir);
  expect(await fs.readlink(defaults)).toBe(outside);
  expect(await fs.readFile(path.join(outside, "Sessions"), "utf8")).toBe("kept");
});

it("writes the first-start seed into a marked profile that has lost its preferences file or its Default folder", async () => {
  for (const lost of ["Default", "Default/Preferences"]) {
    const dir = await at(path.join(folder, `lost-${lost.replace("/", "-")}`));
    await fs.rm(path.join(dir, lost), { recursive: true });
    await keepSavingOff(dir);
    expect(JSON.parse(await fs.readFile(path.join(dir, "Default/Preferences"), "utf8")), lost).toEqual(SEED);
    expect((await fs.stat(path.join(dir, "Default"))).mode & 0o777).toBe(0o700);
  }
});

const BROKEN = "Invalid research browser preferences. Delete Default/Preferences in the research profile folder (MANUSCRIPT_RESEARCH_PROFILE, by default ~/Library/Application Support/Manuscript/research-browser), and the next start writes a new one.";

it("refuses linked or malformed preferences and a Default entry that is not a folder, before it changes anything", async () => {
  const outside = path.join(folder, "outside.json"); await fs.writeFile(outside, '{"keep":1}');
  const cases: [string, (dir: string) => Promise<unknown>, string][] = [
    ["linked file", (dir) => fs.symlink(outside, path.join(dir, "Default/Preferences")), "regular file"],
    ["folder", (dir) => fs.mkdir(path.join(dir, "Default/Preferences")), "regular file"],
    ["broken JSON", (dir) => fs.writeFile(path.join(dir, "Default/Preferences"), "{"), BROKEN],
    ["array", (dir) => fs.writeFile(path.join(dir, "Default/Preferences"), "[]"), BROKEN],
    ["profile section", (dir) => fs.writeFile(path.join(dir, "Default/Preferences"), '{"profile":"x"}'), BROKEN],
    ["autofill section", (dir) => fs.writeFile(path.join(dir, "Default/Preferences"), '{"autofill":[]}'), BROKEN],
  ];
  for (const [name, make, reason] of cases) {
    const dir = path.join(folder, name.replace(" ", "-")); await fs.mkdir(path.join(dir, "Default"), { recursive: true });
    await fs.writeFile(path.join(dir, PROFILE_MARKER), "marker");
    await make(dir);
    await fs.writeFile(path.join(dir, "Default/Login Data"), "x");
    const before = await tree(dir);
    await expect(keepSavingOff(dir), name).rejects.toThrow(reason);
    expect(await tree(dir), name).toEqual(before);
    if (reason !== BROKEN) continue;
    await fs.rm(path.join(dir, "Default/Preferences"));
    await keepSavingOff(dir);
    expect(JSON.parse(await fs.readFile(path.join(dir, "Default/Preferences"), "utf8")), `${name} after the fix that the refusal names`).toEqual(SEED);
  }
  const linked = path.join(folder, "linked-default"), real = path.join(folder, "real-default");
  await fs.mkdir(linked); await fs.mkdir(real); await fs.writeFile(path.join(real, "Preferences"), "{}");
  await fs.symlink(real, path.join(linked, "Default"));
  await expect(keepSavingOff(linked)).rejects.toThrow("symbolic links");
  expect(await fs.readFile(path.join(real, "Preferences"), "utf8")).toBe("{}");
  const flat = path.join(folder, "flat-default"); await fs.mkdir(flat); await fs.writeFile(path.join(flat, "Default"), "x");
  await expect(keepSavingOff(flat)).rejects.toThrow("in a folder");
  expect(await fs.readFile(path.join(flat, "Default"), "utf8")).toBe("x");
  expect(await fs.readFile(outside, "utf8")).toBe('{"keep":1}');
});

it("refuses an unmarked seed-only folder whose preferences are not a JSON object with the same fix, before changing anything", async () => {
  for (const [name, text] of [["broken", "{"], ["array", "[]"]] as const) {
    const dir = path.join(folder, name); await fs.mkdir(dir, { mode: 0o755 }); await fs.mkdir(path.join(dir, "Default"), { mode: 0o755 });
    await fs.writeFile(path.join(dir, "Default/Preferences"), text);
    const before = await tree(dir);
    await expect(at(dir), name).rejects.toThrow(BROKEN);
    expect(await tree(dir), name).toEqual(before);
    expect((await fs.stat(dir)).mode & 0o777, name).toBe(0o755);
  }
});

it("removes the password store by name without reading it, keeps every other file, and leaves a linked Default and the folder it leads to alone", async () => {
  const dir = await researchProfileDir(root, {}, folder);
  const defaults = path.join(dir, "Default");
  const outside = path.join(folder, "outside-store"); await fs.writeFile(outside, "kept");
  for (const name of PASSWORD_STORE.slice(1)) await fs.writeFile(path.join(defaults, name), "x", { mode: 0o000 });
  await fs.symlink(outside, path.join(defaults, PASSWORD_STORE[0]));
  await fs.writeFile(path.join(defaults, "Cookies"), "session");
  const prefs = await fs.readFile(path.join(defaults, "Preferences"), "utf8");
  await removePasswordStore(dir);
  expect((await fs.readdir(defaults)).sort()).toEqual(["Cookies", "Preferences"]);
  expect(await fs.readFile(path.join(defaults, "Preferences"), "utf8")).toBe(prefs);
  expect(await fs.readFile(outside, "utf8")).toBe("kept");
  await fs.rm(defaults, { recursive: true });
  await removePasswordStore(dir);
  const real = path.join(folder, "real-default"); await fs.mkdir(real); await fs.writeFile(path.join(real, "Login Data"), "x");
  await fs.symlink(real, defaults);
  await removePasswordStore(dir);
  expect(await fs.readdir(real)).toEqual(["Login Data"]);
});
