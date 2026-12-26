import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

const APP = path.resolve(import.meta.dirname, "../../..");

// A stand-in latexmk that starts a child of its own and waits, as latexmk waits for pdflatex.
const FAKE = `#!/bin/sh
sleep 60 &
echo "$$ $!" > ../latexmk.pids
wait
`;

// A stand-in server that loads the workspace through Vite, starts a build, and exits once latexmk runs.
const HOST = `
import fs from "node:fs";
import { createViteServer } from "vitest/node";
const vite = await createViteServer({ configFile: false, root: ${JSON.stringify(APP)}, logLevel: "silent", appType: "custom", server: { middlewareMode: true, hmr: false, ws: false } });
const { latexWorkspace } = await vite.ssrLoadModule("/src/lib/latex/workspace.ts");
await latexWorkspace(process.env.THESIS_ROOT).status();
const pids = process.env.THESIS_ROOT + "/latexmk.pids";
const exitOnceRunning = () => fs.existsSync(pids) && fs.readFileSync(pids, "utf8").endsWith("\\n") ? process.exit(0) : setTimeout(exitOnceRunning, 10);
exitOnceRunning();
`;

let root: string;
let bin: string;
let started: number[] = [];

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "latex-lifetime-"));
  bin = fs.mkdtempSync(path.join(os.tmpdir(), "latex-lifetime-bin-"));
  fs.writeFileSync(path.join(bin, "latexmk"), FAKE, { mode: 0o755 });
  execFileSync("git", ["init", "-q"], { cwd: root });
  fs.mkdirSync(path.join(root, "thesis"));
  fs.writeFileSync(path.join(root, "thesis/main.tex"), "\\documentclass{article}\n\\begin{document}\nFirst.\n\\end{document}\n");
  execFileSync("git", ["add", "."], { cwd: root });
});

afterEach(() => {
  for (const pid of started) if (alive(pid)) process.kill(pid, "SIGKILL");
  started = [];
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(bin, { recursive: true, force: true });
});

it("ends a running latexmk and its children when the server process exits", async () => {
  const server = spawn(process.execPath, ["--input-type=module", "--eval", HOST], {
    cwd: APP, stdio: ["ignore", "inherit", "inherit"], env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, THESIS_ROOT: root },
  });
  expect(await new Promise((resolve) => server.on("exit", resolve))).toBe(0);
  started = fs.readFileSync(path.join(root, "latexmk.pids"), "utf8").trim().split(" ").map(Number);
  expect(started).toHaveLength(2);
  const deadline = Date.now() + 2000;
  while (started.some(alive) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  expect(started.filter(alive)).toEqual([]);
}, 30_000);
