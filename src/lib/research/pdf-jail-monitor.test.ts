import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { ChildProcess } from "node:child_process";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const ps = vi.hoisted(() => ({ failures: 0, sandboxed: [] as string[][], samples: [] as number[], jail: undefined as ChildProcess | undefined, beforeSample: undefined as (() => Promise<void>) | undefined }));

vi.mock("node:child_process", async (load) => {
  const actual = await load<typeof import("node:child_process")>();
  const real = (actual.execFile as unknown as Record<symbol, (...args: unknown[]) => Promise<unknown>>)[promisify.custom];
  const execFile = Object.assign((...args: Parameters<typeof actual.execFile>) => actual.execFile(...args), {
    [promisify.custom]: (file: string, ...rest: unknown[]) => {
      if (file === "/usr/bin/sandbox-exec") ps.sandboxed.push(rest[0] as string[]);
      if (file === "/bin/ps" && ps.failures !== 0) {
        ps.failures--;
        return Promise.reject(Object.assign(new Error("ps timed out"), { killed: true, code: null }));
      }
      if (file === "/bin/ps" && ps.beforeSample) {
        return ps.beforeSample().then(() => real(file, ...rest)).then((result) => { ps.samples.push(Number((result as { stdout: string }).stdout.trim()) * 1024); return result; });
      }
      const pending = real(file, ...rest);
      if (file === "/usr/bin/sandbox-exec") ps.jail = (pending as unknown as { child: ChildProcess }).child;
      return pending;
    },
  });
  return { ...actual, execFile, default: { ...actual, execFile } };
});

const { appRoot } = await import("@/lib/app-root");
const { PDF_LIMITS, runInPdfJail, extractPdfText } = await import("./pdf-jail");
const repo = path.join(appRoot(), "examples/minimal-thesis");
const onMac = it.runIf(process.platform === "darwin");
let scratch: string;
beforeEach(async () => { scratch = await fs.mkdtemp(path.join(os.tmpdir(), "pdf-jail-monitor-test-")); });
afterEach(async () => { ps.failures = 0; ps.sandboxed = []; ps.samples = []; ps.jail = undefined; ps.beforeSample = undefined; await fs.rm(scratch, { recursive: true, force: true }); });

onMac("tolerates two failed memory samples in a row", async () => {
  ps.failures = 2;
  await expect(runInPdfJail(repo, "python3", ["-I", "-c", "import time; time.sleep(0.5)"], scratch)).resolves.toMatchObject({ stdout: "" });
  expect(ps.failures).toBe(0);
});

onMac("stops the jail when memory cannot be measured three times in a row", async () => {
  ps.failures = -1;
  await expect(runInPdfJail(repo, "python3", ["-I", "-c", "import time; time.sleep(5)"], scratch)).rejects.toThrow("resident memory could not be measured");
});

onMac("reports a wall-clock kill even when memory samples fail", async () => {
  ps.failures = -1;
  await expect(runInPdfJail(repo, "python3", ["-I", "-c", "import time; time.sleep(5)"], scratch, undefined, 30)).rejects.toMatchObject({ failure: "timed-out" });
});

// Before each memory sample the probe adds one 64 MiB chunk and the sample waits until the probe holds it, so the probe grows by one chunk between two samples however late the samples come under load.
// Unless the monitor stops it, the probe grows past the ceiling.
onMac("keeps the 64 MiB allocation probe below the 768 MiB ceiling", async () => {
  const chunk = 64 * 1024 * 1024;
  const probe = `import resource,sys\ndata=[]\nwhile sys.stdin.buffer.read(1):\n data.append(bytearray(${chunk}))\n print(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss,flush=True)`;
  const peaks: number[] = [];
  ps.beforeSample = () => new Promise<void>((resolve) => {
    const jail = ps.jail!;
    if (peaks.length * chunk > PDF_LIMITS.memoryBytes) return resolve();
    const held = (line?: string) => { if (line !== undefined) peaks.push(Number(line)); jail.stdout!.off("data", held); jail.off("exit", exited); resolve(); };
    const exited = () => held();
    jail.stdout!.on("data", held);
    jail.on("exit", exited);
    jail.stdin!.write("+");
  });
  await expect(runInPdfJail(repo, "python3", ["-I", "-c", probe], scratch)).rejects.toThrow("resident-memory limit");
  console.log(`measured: 64 MiB allocation peak ${peaks.at(-1)} bytes after ${peaks.length} chunks; ${ps.samples.length} memory samples, the last ${ps.samples.at(-1)} bytes; ceiling ${PDF_LIMITS.memoryBytes}`);
  const half = PDF_LIMITS.memoryBytes / 2;
  expect(ps.samples.slice(0, -1).filter((resident) => resident > half)).toEqual([]);
  expect(ps.samples.at(-1)).toBeGreaterThan(half);
  expect(peaks.at(-1)).toBeLessThanOrEqual(PDF_LIMITS.memoryBytes);
}, 60_000);

// The paced case above passes at any poll interval; the loop of the free-running probe that it replaced adds 64 MiB each 4 to 7 ms, and one interval of that growth must fit in the half of the ceiling that the monitor keeps free.
it("polls memory before a reader that adds 64 MiB each 4 ms fills the margin above half the ceiling", () => {
  expect(PDF_LIMITS.memoryPollMs * (64 * 1024 * 1024 / 4)).toBeLessThanOrEqual(PDF_LIMITS.memoryBytes / 2);
});

onMac("kills a reader that outlives the wall-clock alarm, although it uses no CPU", async () => {
  const started = performance.now();
  await expect(runInPdfJail(repo, "python3", ["-I", "-B", "-c", "import time; time.sleep(60)"], scratch, undefined, 120_000, undefined, 3600, 2)).rejects.toMatchObject({ failure: "timed-out" });
  expect(performance.now() - started).toBeLessThan(40_000);
});

onMac("runs the launcher and the reader without writing bytecode", async () => {
  await expect(extractPdfText(repo, path.join(scratch, "none.pdf"), scratch)).rejects.toBeDefined();
  const [args] = ps.sandboxed;
  const launcher = args.findIndex((arg) => arg.endsWith("scripts/pdf-jail.py"));
  expect(args.slice(launcher - 2, launcher)).toEqual(["-I", "-B"]);
  const copy = args[launcher + 7];
  expect(args.slice(launcher + 4)).toEqual([expect.any(String), "-I", "-B", copy, expect.any(String), expect.any(String)]);
  expect(path.basename(copy)).toMatch(/^text-[a-f0-9]{64}\.py$/);
  expect(args[launcher + 3]).toBe("60");
  const profile = args[args.indexOf("-p") + 1];
  expect(profile).toContain(JSON.stringify(await fs.realpath(copy)));
  expect(profile).not.toContain("read-paper/scripts/text.py");
});
