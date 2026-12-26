import fs from "node:fs";
import path from "node:path";

const profile = process.argv.find((arg) => arg.startsWith("--user-data-dir=")).slice("--user-data-dir=".length);
const lease = JSON.parse(fs.readFileSync(path.join(profile, ".manuscript-browser.json"), "utf8"));
fs.writeFileSync(path.join(profile, "lease-at-exec.json"), JSON.stringify({ chrome: lease.chrome, watcher: lease.watcher, env: Object.keys(process.env).sort() }));
await import("./fake-chrome.mjs");
