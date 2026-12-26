import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "verify-board-workspace-")));
const scratch = path.join(work, "instance");
const clone = path.join(scratch, "repo");
const app = path.join(clone, "manuscript");
const source = path.resolve(import.meta.dirname, "../../../..");
const evidence = path.join(work, "evidence");
const verify = path.join(import.meta.dirname, "verify.mjs");

try {
  fs.mkdirSync(app, { recursive: true });
  fs.mkdirSync(path.join(clone, "thesis"));
  fs.writeFileSync(path.join(clone, "thesis/main.tex"), "");
  for (const dir of ["src", "scripts"]) fs.symlinkSync(path.join(source, dir), path.join(app, dir));
  fs.writeFileSync(path.join(scratch, "state.json"), JSON.stringify({
    id: "instance", evidence, scratch, clone, storageFormat: 2, ready: true, procs: {}, url: "http://127.0.0.1:3100",
  }));

  const boardEnv = { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, MANUSCRIPT_ROOT: clone };
  execFileSync(process.execPath, ["scripts/board.ts", "add-card", "--id", "scratch-card", "--title", "Scratch card", "--lane", "other"],
    { cwd: app, env: boardEnv });

  const status = JSON.parse(execFileSync(process.execPath, ["scripts/board.ts", "workspace", "show", "--json"], { cwd: app, env: boardEnv }));
  assert.equal(path.dirname(status.dataDir), path.join(clone, ".manuscript/app-data/workspaces"));
  assert.equal(path.dirname(status.cacheDir), path.join(clone, ".manuscript/cache/workspaces"));
  fs.mkdirSync(status.cacheDir, { recursive: true });
  const cacheAlias = path.join(work, "cache-alias");
  fs.symlinkSync(status.cacheDir, cacheAlias);
  for (const dest of [status.cacheDir, path.dirname(status.cacheDir), cacheAlias, path.join(cacheAlias, "nested")]) {
    const rejected = spawnSync(process.execPath, ["scripts/board.ts", "export", dest], { cwd: app, env: boardEnv, encoding: "utf8" });
    assert.equal(rejected.status, 2);
    assert.match(rejected.stderr, /Choose a separate export folder/);
  }
  assert.deepEqual(fs.readdirSync(status.cacheDir), []);
  const allowed = path.join(work, "board-export");
  execFileSync(process.execPath, ["scripts/board.ts", "export", allowed], { cwd: app, env: boardEnv });
  assert.equal(JSON.parse(fs.readFileSync(path.join(allowed, "cards/scratch-card.json"), "utf8")).title, "Scratch card");
  const inheritedCache = path.join(clone, "inherited-cache");
  const inheritedData = path.join(work, "inherited-data");
  const verifyEnv = {
    ...boardEnv, VERIFY_SCRATCH: work, MANUSCRIPT_ROOT: path.join(work, "inherited-root"),
    MANUSCRIPT_DATA_DIR: inheritedData, MANUSCRIPT_CACHE_DIR: inheritedCache, CANVAS_DIR: path.join(work, "retired-canvas"),
  };
  const canvas = (...args) => execFileSync(process.execPath, [verify, "canvas", "--run", "instance", ...args],
    { encoding: "utf8", env: verifyEnv });
  assert.equal(canvas().trim(), "board.json\ncards/scratch-card.json");
  assert.equal(JSON.parse(canvas("--card", "scratch-card")).title, "Scratch card");
  assert.equal(JSON.parse(canvas("--board")).version, 1);
  const outside = spawnSync(process.execPath, [verify, "canvas", "--run", "instance", "--card", "../board"],
    { encoding: "utf8", env: verifyEnv });
  assert.equal(outside.status, 1);
  assert.match(outside.stderr, /The card was not found in the Experiment Map export/);
  assert.equal(fs.existsSync(inheritedData), false);
  assert.equal(fs.existsSync(inheritedCache), false);
  assert.equal(fs.existsSync(path.join(app, "canvas")), false);
  assert.deepEqual(fs.readdirSync(scratch).sort(), ["repo", "state.json"]);
  for (const [base, text] of [[status.dataDir, "current"], [path.join(clone, ".manuscript"), "legacy"]]) {
    fs.mkdirSync(path.join(base, "runs"), { recursive: true });
    fs.writeFileSync(path.join(base, "runs/test.json"), JSON.stringify(text));
  }
  execFileSync(process.execPath, [verify, "down", "--run", "instance"], { env: verifyEnv });
  assert.equal(JSON.parse(fs.readFileSync(path.join(evidence, "instance/runs/test.json"))), "current");
  assert.equal(fs.existsSync(scratch), false);
  console.log("verify canvas uses the isolated board and down archives the active run records");
} finally { fs.rmSync(work, { recursive: true, force: true }); }
