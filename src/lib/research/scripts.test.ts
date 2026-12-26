import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { acquireLock, releaseLock } from "@/lib/lock";
import { webHosts } from "@/lib/net/host-policy";
import { bibliographyScripts } from "@/lib/bibliography/import";
import { researchTools } from "./host";

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const { promisify } = await import("node:util");
  const execFile = vi.fn();
  Object.defineProperty(execFile, promisify.custom, { value: (...args: unknown[]) => execFile(...args) });
  return { ...actual, execFile };
});
afterEach(() => { vi.clearAllMocks(); vi.unstubAllEnvs(); });

it("passes the host list, Python isolation and abort signal to execFile", async () => {
  const signal = new AbortController().signal;
  vi.mocked(execFile).mockResolvedValue({ stdout: "key\n" } as never);
  expect(await bibliographyScripts("/repo", ["who.int"], signal).run("bib.py", ["key", "10.1000/x"])).toEqual({ stdout: "key\n" });
  expect(execFile).toHaveBeenCalledWith("python3", ["-I", "bib.py", "key", "10.1000/x"], expect.objectContaining({ cwd: "/repo", signal, env: expect.objectContaining({ READ_PAPER_HOSTS: "who.int" }) }));
});

it("wires the research tool's default runner to webHosts and the run signal", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "research-wiring-"));
  const signal = new AbortController().signal;
  try {
    const { execFileSync } = await import("node:child_process");
    execFileSync("git", ["init", "-q"], { cwd: root });
    await fs.mkdir(path.join(root, "references"));
    await fs.writeFile(path.join(root, "references/library.bib"), "");
    await acquireLock(root, { runId: "wiring", sectionId: "burden" });
    vi.mocked(execFile).mockImplementation((async (_program: string, args: string[]) => {
      await fs.appendFile(args.at(-1)!, "@online{who, title={Photonic}, author={{WHO}}, url={https://www.who.int/photonic}}\n");
      return { stdout: "who\n" };
    }) as never);
    const tool = researchTools({ pdfRungs: [] }).find((candidate) => candidate.name === "mcp__research__add_source")!;
    const added = await tool.run({ ref: "https://www.who.int/photonic", expect: { title: "Photonic", author: "WHO" } }, { root, runId: "wiring", signal, images: false });
    expect(added.ok).toBe(true);
    expect(execFile).toHaveBeenCalledWith("python3", expect.arrayContaining(["-I", "add-page"]), expect.objectContaining({ signal, env: expect.objectContaining({ READ_PAPER_HOSTS: webHosts().join(",") }) }));
  } finally {
    await releaseLock(root, "wiring");
    await fs.rm(root, { recursive: true, force: true });
  }
});

it("gives check_source's record lookup the same host list as add_source, with the sign-in and library refusals", async () => {
  vi.stubEnv("MANUSCRIPT_LIBRARY_PROXY", "proxy.library.test");
  vi.stubEnv("MANUSCRIPT_LIBRARY_IDP", "idp.signin.test");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "research-check-wiring-"));
  const signal = new AbortController().signal;
  try {
    const { execFileSync } = await import("node:child_process");
    execFileSync("git", ["init", "-q"], { cwd: root });
    await fs.mkdir(path.join(root, "references"));
    await fs.writeFile(path.join(root, "references/library.bib"), "@article{newton2012photonic, title={Photonic in poor regions of the world}, author={Newton, Charles R}, year={2012}, doi={10.1016/s0140-6736(12)61381-6}}\n");
    await acquireLock(root, { runId: "check-wiring", sectionId: "burden" });
    vi.mocked(execFile).mockRejectedValue(Object.assign(new Error("Command failed"), { stderr: "offline" }) as never);
    const tool = researchTools().find((candidate) => candidate.name === "mcp__research__check_source")!;
    await tool.run({ key: "newton2012photonic" }, { root, runId: "check-wiring", signal, images: false });
    expect(webHosts()).toEqual(expect.arrayContaining(["!proxy.library.test", "!idp.signin.test"]));
    expect(execFile).toHaveBeenCalledWith("python3", expect.arrayContaining(["-I", "record"]), expect.objectContaining({ signal, env: expect.objectContaining({ READ_PAPER_HOSTS: webHosts().join(",") }) }));
  } finally {
    await releaseLock(root, "check-wiring");
    await fs.rm(root, { recursive: true, force: true });
  }
});
