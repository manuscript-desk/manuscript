import "../../../../scripts/research-loader.mjs";
import fs from "node:fs/promises";
import path from "node:path";

const [root, profile, chrome, cleanExitMs] = process.argv.slice(2);
const { createResearchBrowser } = await import("../engine.ts");
const browser = createResearchBrowser(root, { env: { MANUSCRIPT_RESEARCH_CHROME: chrome, MANUSCRIPT_RESEARCH_PROFILE: profile, MANUSCRIPT_RESEARCH_HEADLESS: "1", MANUSCRIPT_WEB_HOSTS: "fixture.test" }, cleanExitMs: cleanExitMs ? Number(cleanExitMs) : undefined });
const quarantine = await fs.mkdtemp(path.join(path.dirname(profile), "killed-quarantine-"));
await browser.printPage("https://fixture.test/page", { quarantine });
process.stdout.write(`${JSON.stringify({ chrome: browser.pid(), watcher: browser.watcherPid() })}\n`);
setInterval(() => {}, 60_000);
