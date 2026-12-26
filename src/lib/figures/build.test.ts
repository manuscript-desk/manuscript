import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readFloats } from "./build";

let out: string;
beforeEach(async () => { out = await fs.mkdtemp(path.join(os.tmpdir(), "figure-aux-")); await fs.mkdir(path.join(out, "prose")); });
afterEach(async () => { await fs.rm(out, { recursive: true, force: true }); });

it("follows only reached aux files, skips cref twins and keeps roman page numbers", async () => {
  const real = await fs.readFile(new URL("./fixtures/prose-aux.txt", import.meta.url), "utf8");
  await fs.writeFile(path.join(out, "main.aux"), String.raw`\@input{prose/one.aux}`);
  await fs.writeFile(path.join(out, "prose/one.aux"), real + String.raw`
\newlabel{fig:one}{{2.3}{iv}{Caption}{figure.2.3}{}}
\newlabel{fig:one@cref}{{[figure][3][2]2.3}{[1][4][]4}{}{}{}}
\@input{prose/two.aux}`);
  await fs.writeFile(path.join(out, "prose/two.aux"), String.raw`\newlabel{tab:two}{{2.4}{5}{Caption}{table.2.4}{}}
\@input{prose/one.aux}`);
  await fs.writeFile(path.join(out, "stale.aux"), String.raw`\newlabel{fig:stale}{{9.1}{99}{Old}{figure.9.1}{}}`);
  expect(await readFloats(out)).toEqual({ "fig:one": { number: "2.3", page: "iv" }, "tab:two": { number: "2.4", page: "5" } });
});
it("does not follow traversal or symbolic links outside the output", async () => {
  await fs.writeFile(path.join(out, "main.aux"), String.raw`\@input{../outside.aux}
\@input{linked.aux}`);
  await fs.symlink("/dev/null", path.join(out, "linked.aux"));
  expect(await readFloats(out)).toEqual({});
});
it("returns no facts for a missing or unreadable aux graph", async () => {
  expect(await readFloats(out)).toBeNull();
  await fs.writeFile(path.join(out, "main.aux"), String.raw`\@input{missing.aux}`);
  expect(await readFloats(out)).toBeNull();
});
