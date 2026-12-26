import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "manuscript-git-env-"));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

it("keeps a commit in a test repository from starting Git's detached maintenance", () => {
  const repo = path.join(root, "repo");
  const trace = path.join(root, "trace.json");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8", env: { ...process.env, GIT_TRACE2_EVENT: trace } });
  fs.mkdirSync(repo);
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  git("config", "commit.gpgsign", "false");
  fs.writeFileSync(path.join(repo, "a.txt"), "a\n");
  git("add", "-A");
  git("commit", "-q", "-m", "init");
  const children = fs.readFileSync(trace, "utf8").trim().split("\n")
    .map((line) => JSON.parse(line) as { event: string; argv?: string[] })
    .filter((event) => event.event === "child_start")
    .map((event) => event.argv?.slice(0, 2).join(" "));
  expect(children).not.toContain("git maintenance");
  expect(git("config", "--get", "maintenance.auto").trim()).toBe("false");
});
