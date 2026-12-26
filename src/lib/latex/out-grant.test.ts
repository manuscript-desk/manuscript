import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { openStorage, workspace } from "../workspace/index.ts";
import { grantDeskOut, verifyDeskOut, type DeskOutGrant } from "./out-grant.ts";
import { readOutputFile } from "./output-file.ts";

let scratch: string;
let root: string;
const selected = () => openStorage(workspace({ MANUSCRIPT_ROOT: root, MANUSCRIPT_CACHE_DIR: path.join(scratch, "cache") }));

beforeEach(async () => {
  scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "desk-out-grant-")));
  root = path.join(scratch, "thesis");
  await fs.mkdir(root);
});
afterEach(async () => { await fs.rm(scratch, { recursive: true, force: true }); });

it("binds the grant to the verified leaf, its directory identity and its checkout", async () => {
  const storage = selected();
  await storage.cache.ensure("latex/out");
  const out = storage.cache.dir("latex/out");
  const grant = await grantDeskOut(storage);
  await expect(verifyDeskOut(root, grant)).resolves.toBe(out);
  await expect(verifyDeskOut(root, { outDir: out } as DeskOutGrant)).rejects.toThrow("private directory");
  await expect(verifyDeskOut(scratch, grant)).rejects.toThrow("private directory");
  await fs.rename(out, out + "-old");
  await fs.mkdir(out, { mode: 0o700 });
  await expect(verifyDeskOut(root, grant)).rejects.toThrow("private directory");
});

it("refuses a loose output mode, a linked leaf and a linked ancestor", async () => {
  const storage = selected();
  await storage.cache.ensure("latex/out");
  const out = storage.cache.dir("latex/out");
  await fs.chmod(out, 0o755);
  await expect(grantDeskOut(storage)).rejects.toThrow("private directory");
  const other = path.join(scratch, "other");
  await fs.rename(out, other);
  await fs.chmod(other, 0o700);
  await fs.symlink(other, out);
  await expect(grantDeskOut(storage)).rejects.toThrow("private directory");
  await fs.unlink(out);
  await fs.rename(other, out);
  const latex = path.dirname(out);
  await fs.rename(latex, other);
  await fs.symlink(other, latex);
  await expect(grantDeskOut(storage)).rejects.toThrow("private directory");
});

it("only reads a regular output with one link", async () => {
  const storage = selected();
  await storage.cache.ensure("latex/out");
  const out = storage.cache.dir("latex/out");
  const fixture = path.join(scratch, "fixture");
  await fs.writeFile(fixture, "test fixture");
  await fs.symlink(fixture, path.join(out, "main.log"));
  await fs.link(fixture, path.join(out, "main.pdf"));
  await fs.mkdir(path.join(out, "main.synctex.gz"));
  await expect(readOutputFile(out, "main.log")).rejects.toMatchObject({ code: "ELOOP" });
  for (const name of ["main.pdf", "main.synctex.gz"]) {
    await expect(readOutputFile(out, name)).rejects.toThrow("regular single-link file");
  }
  await fs.writeFile(path.join(out, "ordinary.log"), "normal output");
  expect((await readOutputFile(out, "ordinary.log")).toString()).toBe("normal output");
});
