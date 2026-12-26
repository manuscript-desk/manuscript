import path from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

const SRC = pathToFileURL(`${path.resolve(import.meta.dirname, "..")}/`).href;

// The worker loads the module with Node's own type stripping, outside Vitest: "@/" is src/, and an import without an extension is a .ts file.
const WORKER = `
const { registerHooks } = require("node:module");
const { parentPort, workerData } = require("node:worker_threads");
registerHooks({
  resolve(specifier, context, next) {
    const local = specifier.startsWith("@/") ? new URL(specifier.slice(2), workerData.src).href : specifier;
    const file = /^(?:file:|\\.\\.?\\/)/.test(local) && !/\\.[cm]?[jt]sx?$/.test(local) ? local + ".ts" : local;
    const resolved = next(file, context);
    return resolved.url.endsWith(".ts") ? { ...resolved, format: "module-typescript" } : resolved;
  },
});
import(workerData.module).then(
  (module) => parentPort.postMessage({ value: module[workerData.name](...workerData.args) }),
  (error) => parentPort.postMessage({ error: String(error) }),
);
`;

/**
 * Calls a pure export of a TypeScript module in a worker thread and stops the worker after `ms`, so a synchronous loop
 * that never ends fails the test instead of hanging the suite. Arguments and the result must be structured-cloneable.
 */
export function boundedCall(module: string, name: string, args: unknown[], ms: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(WORKER, { eval: true, workerData: { src: SRC, module: pathToFileURL(module).href, name, args } });
    const timer = setTimeout(() => {
      void worker.terminate();
      reject(new Error(`${name} did not return within ${ms} ms`));
    }, ms);
    worker.once("message", (message: { value?: unknown; error?: string }) => {
      clearTimeout(timer);
      void worker.terminate();
      if (message.error !== undefined) reject(new Error(message.error));
      else resolve(message.value);
    });
    worker.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}
