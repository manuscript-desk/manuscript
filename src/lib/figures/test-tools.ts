import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { appRoot } from "@/lib/app-root";

const runs = (command: string) => { try { execFileSync(command, ["--version"], { stdio: "ignore" }); return true; } catch { return false; } };

export const lintTools = runs("latexindent") && runs("chktex") && fs.existsSync(path.join(appRoot(), "node_modules/.bin/cspell"));
export const requireLintTools = process.env.REQUIRE_LINT_TOOLS === "1";
export const lintToolsMissing = "REQUIRE_LINT_TOOLS is 1 but latexindent, chktex or cspell is missing";
