#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const DOC = path.resolve(DIR, "../features/mac-app.md");
const md = fs.readFileSync(DOC, "utf8");

const match = md.match(/\*\*Clean up\.\*\*[\s\S]*?```sh\n([\s\S]*?)\n[ \t]*```/);
assert.ok(match, "Clean up sh block not found in features/mac-app.md");
const rawBlock = match[1]
  .split("\n")
  .map((line) => line.replace(/^  /, ""))
  .join("\n");
assert.ok(rawBlock.startsWith("S=<the printed path>\n"), "Clean up block must start with S=<the printed path>");

const LSREG = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";
const body = rawBlock
  .replace(/^S=<the printed path>\n/, "")
  .replaceAll(LSREG, "lsregister");

// This pattern scan is a first line of defence only, not a full bash parser.
const forbidden = [
  ["/bin/", /\/bin\//],
  ["/usr/bin/", /\/usr\/bin\//],
  ["command ", /\bcommand\s/],
  ["builtin ", /\bbuiltin\s/],
  ["backslash command", /\\[a-zA-Z]/],
  ["find", /\bfind\b/],
  ["unlink", /\bunlink\b/],
  ["rmdir", /\brmdir\b/],
];
for (const [label, re] of forbidden) {
  assert.ok(!re.test(body), `Clean up block must not contain ${label}`);
}
const sGuardMatches = body.match(/\^\/tmp\/verify-mac-app-\[A-Za-z0-9\]\+\$/g) ?? [];
assert.equal(sGuardMatches.length, 2, `Clean up block must contain ^/tmp/verify-mac-app-[A-Za-z0-9]+$ twice (got ${sGuardMatches.length})`);

const work = fs.mkdtempSync(path.join(os.tmpdir(), "mac-cleanup-test-"));
const fakeHome = path.join(work, "home");
const stubBin = path.join(work, "bin");
const sentinels = [
  path.join(fakeHome, "Library", "Preferences", "sentinel.plist"),
  path.join(fakeHome, "Library", "WebKit", "sentinel"),
  path.join(fakeHome, "Library", "Caches", "sentinel"),
];
fs.mkdirSync(stubBin, { recursive: true });
for (const file of sentinels) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "keep\n");
}
for (const [cmd, tag] of [
  ["rm", "RM"],
  ["defaults", "DEFAULTS"],
  ["lsregister", "LSREGISTER"],
]) {
  const p = path.join(stubBin, cmd);
  fs.writeFileSync(p, `#!/bin/sh\nprintf '${tag} %s\\n' "$*"\n`, { mode: 0o755 });
}

const harness = [
  'rm() { printf "RM %s\\n" "$*"; }',
  'defaults() { printf "DEFAULTS %s\\n" "$*"; }',
  'lsregister() { printf "LSREGISTER %s\\n" "$*"; }',
  body,
].join("\n");

const goodS = fs.mkdtempSync("/tmp/verify-mac-app-");
const goodBase = path.basename(goodS);
const goodId = `org.manuscript.app.verify-${goodBase}`;
const extraTmpDirs = [];

function writeFixture(dir, { envS = dir, extraEnv = "", idContent = `org.manuscript.app.verify-${path.basename(dir)}\n`, missingId = false } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "env.sh"),
    `S=${JSON.stringify(envS)}\nD=${JSON.stringify(path.join(dir, "apps"))}\n${extraEnv}`,
  );
  const idFile = path.join(dir, "id");
  if (missingId) fs.rmSync(idFile, { force: true });
  else fs.writeFileSync(idFile, idContent);
}

function runHarness(sVal) {
  const env = { ...process.env, HOME: fakeHome, PATH: `${stubBin}:${process.env.PATH ?? ""}` };
  if (sVal !== null) env.S = sVal;
  else delete env.S;
  return spawnSync("bash", ["-c", harness], { env, encoding: "utf8" });
}

function assertSentinelsIntact(label) {
  for (const file of sentinels) {
    assert.ok(fs.existsSync(file), `sentinel ${file} missing after ${label}`);
  }
}

try {
  writeFixture(goodS);
  const ok = runHarness(goodS);
  assert.equal(ok.status, 0, `expected exit 0, got ${ok.status}:\n${ok.stdout}\n${ok.stderr}`);
  const lines = ok.stdout.trim().split("\n");
  assert.deepEqual(lines, [
    `LSREGISTER -u ${goodS}/apps/Manuscript.app`,
    `DEFAULTS delete ${goodId}`,
    `RM -rf ${fakeHome}/Library/Preferences/${goodId}.plist ${fakeHome}/Library/WebKit/${goodId} ${fakeHome}/Library/Caches/${goodId}`,
    `RM -rf ${goodS}`,
  ]);
  assertSentinelsIntact("valid id");

  const badIds = [
    ["empty", "", {}],
    ["missing", "", { missingId: true }],
    ["real bundle id", "org.manuscript.app\n", {}],
    ["slash", `${goodId}/extra\n`, {}],
    ["dotdot sibling", "org.manuscript.app.verify-x/../OtherApp\n", {}],
    ["dotdot caches", "org.manuscript.app.verify-x/../../Caches\n", {}],
    ["newline", `${goodId}\nextra\n`, {}],
    ["empty suffix", "org.manuscript.app.verify-\n", {}],
    ["different suffix", "org.manuscript.app.verify-other\n", {}],
  ];
  for (const [label, idContent, opts] of badIds) {
    writeFixture(goodS, { idContent, ...opts });
    const r = runHarness(goodS);
    assert.notEqual(r.status, 0, `bad id (${label}) must exit non-zero; stdout=${r.stdout}`);
    assert.ok(!r.stdout.includes("RM "), `bad id (${label}) must not run rm; stdout=${r.stdout}`);
    assertSentinelsIntact(`bad id (${label})`);
  }

  const dashS = `${goodS}-dash`;
  const dotS = `${goodS}.dot`;
  const usS = `${goodS}_us`;
  const rewrittenS = `${goodS}-rewritten`;
  extraTmpDirs.push(dashS, dotS, usS, rewrittenS);

  const nestedS = path.join(goodS, "nested");
  const subDir = path.join(goodS, "sub");
  fs.mkdirSync(subDir, { recursive: true });
  const dotdotS = `${subDir}/..`;
  const unanchoredS = path.join(work, "tmp", "verify-mac-app-abc123");
  const otherS = path.join(work, "other");
  const markerFile = path.join(work, "sourced.marker");
  const touchMarker = `touch ${JSON.stringify(markerFile)}\n`;

  writeFixture(nestedS, { extraEnv: touchMarker });
  writeFixture(goodS);
  writeFixture(dashS, { extraEnv: touchMarker });
  writeFixture(dotS, { extraEnv: touchMarker });
  writeFixture(usS, { extraEnv: touchMarker });
  writeFixture(rewrittenS);
  writeFixture(unanchoredS, { extraEnv: touchMarker });
  writeFixture(otherS, { extraEnv: touchMarker });

  const hostileS = [
    ["unset", null],
    ["empty", ""],
    ["nested under goodS", nestedS],
    ["sub/.. traversal", dotdotS],
    ["dash in suffix", dashS],
    ["dot in suffix", dotS],
    ["underscore in suffix", usS],
    ["unanchored verify-mac-app", unanchoredS],
    ["other dir with marker env.sh", otherS],
  ];
  for (const [label, sVal] of hostileS) {
    const r = runHarness(sVal);
    assert.notEqual(r.status, 0, `bad S (${label}) must exit non-zero; stdout=${r.stdout}`);
    assert.ok(!r.stdout.includes("RM "), `bad S (${label}) must not run rm; stdout=${r.stdout}`);
    assertSentinelsIntact(`bad S (${label})`);
  }
  assert.ok(!fs.existsSync(markerFile), "env.sh under a hostile S must not be sourced");

  writeFixture(goodS, { envS: rewrittenS, idContent: `org.manuscript.app.verify-${path.basename(rewrittenS)}\n` });
  const rTamper = runHarness(goodS);
  assert.notEqual(rTamper.status, 0, `env.sh rewriting S must exit non-zero; stdout=${rTamper.stdout}`);
  assert.ok(!rTamper.stdout.includes("RM "), `env.sh rewriting S must not run rm; stdout=${rTamper.stdout}`);
  assertSentinelsIntact("env.sh rewriting S");

  for (const dir of [nestedS, subDir, dashS, dotS, usS, rewrittenS, unanchoredS, otherS]) {
    assert.ok(fs.existsSync(dir), `hostile fixture folder ${dir} must still exist after refusals`);
  }

  console.log(`PASS test-mac-cleanup (1 valid + ${badIds.length} bad IDs + ${hostileS.length + 1} bad S cases)`);
} finally {
  fs.rmSync(work, { recursive: true, force: true });
  fs.rmSync(goodS, { recursive: true, force: true });
  for (const d of extraTmpDirs) fs.rmSync(d, { recursive: true, force: true });
}
