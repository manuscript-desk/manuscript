#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const packageRoot = path.resolve(import.meta.dirname, "..");
const repoRoot = path.resolve(
  execFileSync("git", ["rev-parse", "--show-toplevel"], {
    cwd: packageRoot,
    encoding: "utf8",
  }).trim(),
);
const prefix = path.relative(repoRoot, packageRoot).split(path.sep).join("/");

const FORBIDDEN_PATH_RULES = [
  { label: "env-file", regex: /(^|\/)\.env(?:\.(?!example$|sample$)[^/]+)?$/i },
  { label: "sqlite-db", regex: /\.sqlite(?:3|-wal|-shm)?$/i },
  { label: "auth-file", regex: new RegExp("(^|/)chatgpt-" + "auth\\.json$", "i") },
  { label: "private-key-file", regex: /(^|\/)(?:id_rsa|id_ed25519|.*\.(?:pem|key))$/i },
  { label: "ds-store", regex: /(^|\/)\.DS_Store$/ },
  { label: "build-artifact", regex: /(^|\/)(?:node_modules|\.next|mac\/\.build|\.manuscript[^/]*)(\/|$)/ },
];

const FORBIDDEN_CONTENT_RULES = [
  { label: "local-home-path", regex: new RegExp("(?:/" + "Users/|C:\\\\Users\\\\)") },
  { label: "private-key-block", regex: new RegExp("-----BEGIN " + "(?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----") },
  { label: "github-token", regex: /\b(?:ghp|gho|ghu|ghs)_[A-Za-z0-9]{36}\b/ },
  { label: "github-pat", regex: /\bgithub_pat_[A-Za-z0-9_]{60,}\b/ },
  { label: "aws-access-key", regex: /\bAKIA[0-9A-Z]{16}\b/ },
  { label: "slack-token", regex: /\bxox[baprs]-[0-9A-Za-z-]{20,}\b/ },
  { label: "anthropic-key", regex: /\bsk-ant-[A-Za-z0-9_-]{32,}\b/ },
  { label: "openai-key", regex: /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}\b/ },
];

// Export tooling in the private repository holds its own literal blocklist rules and is never exported publicly.
const SKIP_CONTENT_FILES = new Set(["scripts/export-oss.mjs"]);

const lsArgs = prefix ? ["ls-files", "-z", "--", prefix] : ["ls-files", "-z"];
const tracked = execFileSync("git", lsArgs, { cwd: repoRoot, encoding: "utf8" })
  .split("\0")
  .filter(Boolean)
  .map((repoRel) => (prefix ? repoRel.slice(prefix.length + 1) : repoRel))
  .filter(Boolean)
  .sort();

const hits = [];

for (const rel of tracked) {
  for (const rule of FORBIDDEN_PATH_RULES) {
    if (rule.regex.test(rel)) {
      hits.push({ file: rel, line: 0, label: rule.label, detail: "forbidden tracked path" });
    }
  }

  if (SKIP_CONTENT_FILES.has(rel)) continue;

  const fullPath = path.join(packageRoot, rel);
  if (!fs.existsSync(fullPath)) continue;
  const stat = fs.lstatSync(fullPath);
  if (stat.isSymbolicLink() || stat.isDirectory()) continue;

  const buf = fs.readFileSync(fullPath);
  if (buf.includes(0)) continue;

  const lines = buf.toString("utf8").split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    for (const rule of FORBIDDEN_CONTENT_RULES) {
      if (rule.regex.test(line)) {
        hits.push({ file: rel, line: i + 1, label: rule.label, detail: line.trim().slice(0, 120) });
      }
    }
  }
}

if (hits.length > 0) {
  console.error(`Repository hygiene check FAILED with ${hits.length} hit(s) across ${tracked.length} tracked files:`);
  for (const hit of hits) {
    console.error(`  ${hit.file}:${hit.line} [${hit.label}] ${hit.detail}`);
  }
  process.exit(1);
}

console.log(`Repository hygiene check PASSED (0 hits across ${tracked.length} tracked files).`);
