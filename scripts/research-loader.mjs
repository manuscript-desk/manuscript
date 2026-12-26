import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const appDir = path.resolve(import.meta.dirname, "..");
registerHooks({
  load(url, context, next) {
    if (url.startsWith("file:") && url.endsWith(".ts")) return { format: "module", shortCircuit: true,
      source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText };
    return next(url, context);
  },
  resolve(specifier, context, next) {
    if (context.conditions.includes("require")) return next(specifier, context);
    let target = specifier;
    if (specifier.startsWith("@/")) target = pathToFileURL(path.join(appDir, "src", specifier.slice(2))).href;
    else if (specifier.startsWith(".") && context.parentURL) target = new URL(specifier, context.parentURL).href;
    if (target.startsWith("file:") && !path.extname(fileURLToPath(target))) {
      for (const suffix of [".ts", "/index.ts"]) if (existsSync(fileURLToPath(target + suffix))) { target += suffix; break; }
    }
    return next(target, context);
  },
});
