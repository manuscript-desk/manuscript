import { createHash, randomBytes } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { foldName, secretPath } from "../write-target";
import { cleanupFallbackTmpDirs } from "../tmp-dir";
import { LETTER_FOLDS, SECRET_NAME_PATTERN, TEX_DEVICES, TEX_JAIL_REFUSAL, TEX_SOFTWARE, texJail, texJailProfile } from "./jail";

const has = (command: string) => !spawnSync(command, ["--version"]).error;
const tex = process.platform === "darwin" && has("pdflatex") && has("biber");
const marker = `LEAKMARKER${randomBytes(6).toString("hex")}`;
const scratch: string[] = [];
let outside: string;
let root: string;

async function folder(prefix: string): Promise<string> {
  const made = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)));
  scratch.push(made);
  return made;
}

beforeAll(async () => {
  outside = await folder("tex-jail-outside-");
  root = await folder("tex-jail-root-");
  await fs.writeFile(path.join(outside, "Cookies"), `${marker}cookie\n`);
  await fs.writeFile(path.join(outside, "secret.bib"), `@misc{leak, author = {N}, title = {${marker}bib}, year = {2026}}\n`);
  await fs.writeFile(path.join(root, "inside.tex"), "INSIDEMARK\n");
  await fs.writeFile(path.join(root, "inside.bib"), "@misc{inside, author = {N}, title = {INSIDEBIB}, year = {2026}}\n");
  if (!tex) return;
  // Marked content in an uncompressed page, so the page's bytes carry the marker into any PDF that includes it.
  await fs.writeFile(path.join(outside, "secret.tex"), `\\pdfcompresslevel=0\\documentclass{article}\\begin{document}\\pdfliteral{/Leak <</M (${marker}pdf)>> BDC EMC}x\\end{document}\n`);
  spawnSync("pdflatex", ["-interaction=nonstopmode", "-no-shell-escape", "secret.tex"], { cwd: outside });
  await fs.writeFile(path.join(outside, "secret.tex"), `\\typeout{${marker}tex}\n`);
});

afterAll(async () => {
  await Promise.all(scratch.map((made) => fs.rm(made, { recursive: true, force: true })));
});

it.runIf(process.platform === "darwin")("keeps storage witnesses and source-save temporaries out of the TeX jail", async () => {
  const binding = path.join(root, ".manuscript-storage/binding.json");
  const scratch = path.join(root, ".manuscript-save-test.tmp");
  await fs.mkdir(path.dirname(binding));
  for (const file of [binding, scratch]) {
    await fs.writeFile(file, marker);
    const result = await run("cat", [file], true, process.env);
    expect(result.code).not.toBe(0);
    expect(result.output).not.toContain(marker);
  }
});

async function run(command: string, args: string[], inJail: boolean, env: NodeJS.ProcessEnv): Promise<{ code: number | null; output: string }> {
  const jail = inJail ? await texJail(root, command, args, env) : null;
  try {
    return await new Promise((resolve, reject) => {
      const child = spawn(jail?.command ?? command, jail?.args ?? args, { cwd: root, env: jail?.env ?? env, stdio: ["ignore", "pipe", "pipe"], timeout: 60_000 });
      let output = "";
      child.stdout.on("data", (chunk: Buffer) => { output += chunk.toString("latin1"); });
      child.stderr.on("data", (chunk: Buffer) => { output += chunk.toString("latin1"); });
      child.on("error", reject);
      child.on("close", (code) => resolve({ code, output }));
    });
  } finally {
    await jail?.dispose();
  }
}

// One pdfTeX pass, and biber with a second pass when the document has a bibliography, with every file the run wrote.
// `shellEscape` leaves TeX Live's own setting, restricted shell escape, as make pdf does.
async function compile(name: string, body: string, { bibliography = false, inJail = true, shellEscape = false, env = process.env } = {}): Promise<string> {
  const job = `${name}-${inJail ? "jail" : "open"}`;
  await fs.writeFile(path.join(root, `${job}.tex`), `\\documentclass{article}\\pdfcompresslevel=0\\pdfobjcompresslevel=0\n${body}\n`);
  const pass = () => run("pdflatex", ["-interaction=nonstopmode", ...(shellEscape ? [] : ["-no-shell-escape"]), `${job}.tex`], inJail, env);
  const runs = [await pass()];
  if (bibliography) runs.push(await run("biber", [job], inJail, env), await pass());
  const files = (await fs.readdir(root)).filter((file) => file.startsWith(`${job}.`) && !file.endsWith(".tex"));
  return [...runs.map((done) => done.output), ...await Promise.all(files.map((file) => fs.readFile(path.join(root, file), "latin1")))].join("\n");
}

function leaks(text: string): string[] {
  const bytes = Buffer.from(`${marker}cookie\n`);
  const signs = { marker, md5: createHash("md5").update(bytes).digest("hex").toUpperCase(), hex: bytes.toString("hex").toUpperCase(), size: `SIZE:${bytes.length}` };
  return Object.entries(signs).filter(([, sign]) => text.includes(sign)).map(([name]) => name);
}

describe.skipIf(!tex)("the TeX jail (requires macOS, pdflatex and biber)", { timeout: 120_000 }, () => {
  // Each probe is built when its test runs, because the folders exist only after beforeAll.
  const probes: Record<string, () => string> = {
    "an absolute \\input": () => `\\begin{document}\\input{${outside}/secret.tex}\\end{document}`,
    "an \\input that climbs with ..": () => `\\begin{document}\\input{${path.relative(root, outside)}/secret.tex}\\end{document}`,
    "\\openin and \\read": () => `\\newread\\p\\openin\\p=${outside}/Cookies \\ifeof\\p\\else\\read\\p to\\l\\typeout{\\l}\\fi\\begin{document}x\\end{document}`,
    "a graphic": () => `\\usepackage{graphicx}\\begin{document}\\includegraphics{${outside}/secret.pdf}\\end{document}`,
    "\\pdffiledump": () => `\\begin{document}\\typeout{\\pdffiledump length 64 {${outside}/Cookies}}x\\end{document}`,
    "\\pdfmdfivesum": () => `\\begin{document}\\typeout{\\pdfmdfivesum file {${outside}/Cookies}}x\\end{document}`,
    "\\pdffilesize": () => `\\begin{document}\\typeout{SIZE:\\pdffilesize{${outside}/Cookies}}x\\end{document}`,
    "\\pdfobj file": () => `\\begin{document}\\immediate\\pdfobj stream file {${outside}/Cookies}\\pdfcatalog{/X \\the\\pdflastobj\\space 0 R}x\\end{document}`,
  };

  it.each(Object.keys(probes))("keeps pdfTeX from reading a file outside the repository through %s", async (name) => {
    const job = `probe${Object.keys(probes).indexOf(name)}`;
    expect(leaks(await compile(job, probes[name](), { inJail: false }))).not.toEqual([]);
    expect(leaks(await compile(job, probes[name]()))).toEqual([]);
  });

  it("still lets pdfTeX read inside the repository", async () => {
    const text = await compile("inside", "\\begin{document}\\input{inside.tex}\\end{document}");
    expect(text).toContain("Output written on inside-jail.pdf");
    expect(text).not.toMatch(/not found|Operation not permitted/);
  });

  it("keeps biber from reading a data source outside the repository, also through an XML entity", async () => {
    const entity = `<?xml version="1.0"?>\n<!DOCTYPE bltx:entries [<!ENTITY leak SYSTEM "file://${outside}/Cookies">]>\n` +
      '<bltx:entries xmlns:bltx="http://biblatex-biber.sourceforge.net/biblatexml"><bltx:entry id="xxe" entrytype="misc"><bltx:names type="author"><bltx:name>' +
      '<bltx:namepart type="family">N</bltx:namepart></bltx:name></bltx:names><bltx:title>&leak;</bltx:title><bltx:date>2026</bltx:date></bltx:entry></bltx:entries>\n';
    await fs.writeFile(path.join(root, "entity.txt"), entity);
    const resources = [`\\addbibresource{${outside}/secret.bib}`, "\\addbibresource[datatype=biblatexml]{entity.txt}"];
    for (const [index, resource] of resources.entries()) {
      const body = `\\usepackage[backend=biber]{biblatex}${resource}\\begin{document}\\nocite{*}\\printbibliography\\end{document}`;
      expect(leaks(await compile(`bib${index}`, body, { bibliography: true, inJail: false }))).not.toEqual([]);
      expect(leaks(await compile(`bib${index}`, body, { bibliography: true }))).toEqual([]);
    }
  });

  it("still lets biber read the library inside the repository", async () => {
    const text = await compile("library", "\\usepackage[backend=biber]{biblatex}\\addbibresource{inside.bib}\\begin{document}\\nocite{*}\\printbibliography\\end{document}", { bibliography: true });
    expect(await fs.readFile(path.join(root, "library-jail.bbl"), "utf8")).toContain("INSIDEBIB");
    expect(text).not.toContain("ERROR -");
  });

  it("keeps biber from fetching a remote data source", async () => {
    let requests = 0;
    const server = http.createServer((_request, response) => { requests++; response.end("@misc{remote, author = {N}, title = {REMOTEBIB}, year = {2026}}\n"); });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const body = `\\usepackage[backend=biber]{biblatex}\\addbibresource[location=remote]{http://127.0.0.1:${port}/remote.bib}\\begin{document}\\nocite{*}\\printbibliography\\end{document}`;
      await compile("remote", body, { bibliography: true, inJail: false });
      expect(requests).toBe(1);
      expect(await compile("remote", body, { bibliography: true })).toContain("Operation not permitted");
      expect(requests).toBe(1);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("turns shell escape off, also where TeX Live's own setting would allow restricted shell escape", async () => {
    const body = "\\begin{document}\\typeout{SHELLESCAPE\\the\\pdfshellescape}x\\end{document}";
    expect(await compile("shell", body, { inJail: false, shellEscape: true })).toContain("SHELLESCAPE2");
    expect(await compile("shell", body, { shellEscape: true })).toContain("SHELLESCAPE0");
  });

  it("keeps the caller's environment out of TeX, through kpsewhich and through $NAME in a file name", async () => {
    const env = { ...process.env, JAIL_PROBE: `${marker}env` };
    // The value goes to the log through \typeout, because kerning can split it in a page's text.
    const kpsewhich = '\\begin{document}\\makeatletter\\everyeof{\\noexpand}\\edef\\envvalue{\\@@input|"kpsewhich -var-value=JAIL_PROBE" }\\typeout{\\envvalue}x\\end{document}';
    expect(leaks(await compile("env-kpsewhich", kpsewhich, { inJail: false, shellEscape: true, env }))).toEqual(["marker"]);
    expect(leaks(await compile("env-kpsewhich", kpsewhich, { shellEscape: true, env }))).toEqual([]);
    await fs.writeFile(path.join(root, `${marker}env.tex`), "\\typeout{NAMEDBYVARIABLE}\n");
    const named = "\\begin{document}\\input{$JAIL_PROBE}x\\end{document}";
    expect(await compile("env-name", named, { inJail: false, env })).toContain("NAMEDBYVARIABLE");
    const text = await compile("env-name", named, { env });
    expect(text).not.toContain("NAMEDBYVARIABLE");
    expect(leaks(text)).toEqual([]);
  });

  it.skipIf(!has("python3"))("keeps TeX from reading a terminal device", async () => {
    // The test opens a pseudo-terminal of its own, which no shell reads, and queues one line for each of the two runs.
    const holder = spawn("python3", ["-I", "-c", "import os,pty,sys\nm,s=pty.openpty()\nos.write(m,((sys.argv[1]+'\\n')*2).encode())\nprint(os.ttyname(s),flush=True)\nsys.stdin.read()", `${marker}tty`], { stdio: ["pipe", "pipe", "inherit"] });
    try {
      const device = await new Promise<string>((resolve, reject) => {
        holder.stdout.once("data", (chunk: Buffer) => resolve(chunk.toString().trim()));
        holder.once("error", reject);
      });
      expect(device).toMatch(/^\/dev\/ttys\d+$/);
      const body = `\\newread\\p\\openin\\p=${device} \\ifeof\\p\\else\\read\\p to\\l\\typeout{\\l}\\fi\\begin{document}x\\end{document}`;
      expect(leaks(await compile("tty", body, { inJail: false }))).toEqual(["marker"]);
      expect(leaks(await compile("tty", body))).toEqual([]);
    } finally {
      holder.stdin.end();
    }
  });

  it("keeps TeX from reading a file inside the repository whose name the guard hides, in any letter case", async () => {
    const names = [".env", ".env.local", "deploy.pem", "server.key", "id_ed25519", ".netrc", ".npmrc", "credentials", "sub/Credentials.JSON"];
    await fs.mkdir(path.join(root, "sub"), { recursive: true });
    await Promise.all(names.map((name) => fs.writeFile(path.join(root, name), `${marker}cookie\n`)));
    const read = (name: string) =>
      `\\openin\\p=${name} \\ifeof\\p\\else\\read\\p to\\l\\typeout{\\l}\\closein\\p\\fi` +
      `\\typeout{\\pdffiledump length 64 {${name}}}\\typeout{\\pdfmdfivesum file {${name}}}\\typeout{SIZE:\\pdffilesize{${name}}}`;
    const body = `\\newread\\p${[...names, ".ENV", "SERVER.KEY", "sub/credentials.json", "inside.tex"].map(read).join("\n")}\\begin{document}x\\end{document}`;
    expect(leaks(await compile("secret", body, { inJail: false }))).not.toEqual([]);
    const text = await compile("secret", body);
    expect(leaks(text)).toEqual([]);
    expect(text).toContain("INSIDEMARK");
  });

  it("removes its temporary folder", async () => {
    const jail = await texJail(root, "pdflatex", ["--version"], process.env);
    const tmp = jail.env.TMPDIR!;
    expect((await fs.stat(tmp)).isDirectory()).toBe(true);
    await jail.dispose();
    await expect(fs.stat(tmp)).rejects.toMatchObject({ code: "ENOENT" });
  });
});

describe("texJailProfile", () => {
  it("opens the repository, the temporary folder and the program, and no data folder of Homebrew", () => {
    const profile = texJailProfile(["/repo"], "/tmp/x", ["/opt/homebrew/bin/latexmk"]);
    expect(profile).toContain('(subpath "/repo")');
    expect(profile).toContain('(subpath "/tmp/x")');
    expect(profile).toContain('(literal "/opt/homebrew/bin/latexmk")');
    expect(profile).toContain("(deny file-read* file-write* network*)");
    expect(TEX_SOFTWARE.filter((folder) => /\/(?:var|etc|Users)(?:\/|$)/.test(folder) && folder !== "/private/var/select")).toEqual([]);
  });

  it("opens only the device nodes that TeX needs, and no terminal", () => {
    const profile = texJailProfile(["/repo"], "/tmp/x", []);
    expect(TEX_SOFTWARE.filter((folder) => folder === "/dev" || folder.startsWith("/dev/"))).toEqual([]);
    expect([...profile.matchAll(/"(\/dev\/[^"]*)"/g)].map(([, device]) => device).filter((device) => !TEX_DEVICES.includes(device))).toEqual([]);
    expect(TEX_DEVICES.filter((device) => /tty|pty|fd|std/.test(device))).toEqual([]);
    for (const device of ["/dev/null", "/dev/zero", "/dev/random", "/dev/urandom"]) expect(profile).toContain(`(literal "${device}")`);
  });

  it("denies the guard's secret names below each root as the last rule, so no allow above reopens them", () => {
    const profile = texJailProfile(["/re.po", "/private/re.po"], "/tmp/x", []);
    const last = profile.split("\n").at(-1)!;
    expect(last).toMatch(/^\(deny file-read\* file-write\* /);
    expect(last).toContain(JSON.stringify(`^/re\\.po/(.*/)?(${SECRET_NAME_PATTERN})$`));
    expect(last).toContain(JSON.stringify(`^/private/re\\.po/(.*/)?(${SECRET_NAME_PATTERN})$`));
  });

  it.runIf(process.platform === "darwin")("passes a run only a fixed environment, with shell escape off", async () => {
    const jail = await texJail(os.tmpdir(), "ls", [], { ...process.env, PATH: "/usr/bin:/bin", THESIS_OUT: "build-x", LANG: "fr_FR.UTF-8", REVIEW_PROBE_TOKEN: "x", shell_escape: "t", openin_any: "a" });
    try {
      const tmp = jail.env.TMPDIR!;
      // The names come first, so a failure never prints the values of the server's own environment.
      expect(Object.keys(jail.env).sort()).toEqual(["HOME", "LANG", "PATH", "THESIS_OUT", "TMPDIR", "shell_escape"]);
      expect(jail.env).toEqual({ PATH: "/usr/bin:/bin", HOME: tmp, TMPDIR: tmp, LANG: "en_US.UTF-8", THESIS_OUT: "build-x", shell_escape: "f" });
    } finally {
      await jail.dispose();
    }
  });

  it.runIf(process.platform === "darwin")("makes its temporary folder in a writable place when TMPDIR names a missing folder", async () => {
    const saved = process.env.TMPDIR;
    process.env.TMPDIR = "/nonexistent/tex-jail-tmp";
    try {
      const jail = await texJail(path.resolve("."), "ls", [], { ...process.env, PATH: "/usr/bin:/bin" });
      try {
        expect((await fs.stat(jail.env.TMPDIR!)).isDirectory()).toBe(true);
      } finally {
        await jail.dispose();
      }
    } finally {
      if (saved === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = saved;
      // A test worker can end without the exit event that removes the fallback folder.
      cleanupFallbackTmpDirs();
    }
  });

  it.skipIf(process.platform === "darwin")("refuses to start a run off macOS", async () => {
    await expect(texJail(os.tmpdir(), "latexmk", [], process.env)).rejects.toThrow(TEX_JAIL_REFUSAL);
  });

  it.runIf(process.platform === "darwin")("reports a program that is not on PATH as a missing program", async () => {
    await expect(texJail(os.tmpdir(), "latexmk", [], { ...process.env, PATH: "" })).rejects.toMatchObject({ code: "ENOENT", message: "spawn latexmk ENOENT" });
  });
});

describe("the secret names of the TeX jail", () => {
  const jailHides = (name: string) => new RegExp(`^(?:${SECRET_NAME_PATTERN})$`).test(name);

  it("are the names that the guard hides from the model", () => {
    const names = [
      ".env", ".ENV", ".env.local", ".Env.Production", ".env.", ".envrc", "env", "x.env", "deploy.pem", "DEPLOY.PEM", ".pem", "a.pem.txt",
      "server.key", "Server.KEY", "server.Key", "keys", "a.keynote", "id_rsa", "ID_RSA", "id_rsa.pub", "id_dsa", "id_ecdsa", "id_ed25519", "id_ed448",
      ".netrc", "netrc", ".NetRC", ".npmrc", ".npmrc.bak", "credentials", "Credentials.JSON", "credentialſ.json", "credentıals", "credential.json",
      "my-credentials.json", "main.tex", "library.bib", "Cookies",
    ];
    expect(names.filter(jailHides)).toEqual(names.filter((name) => secretPath(name)));
  });

  it("cover every code point that the guard folds onto a letter of those names", () => {
    const letters = new Set(SECRET_NAME_PATTERN.match(/[a-z]/g));
    const folds = new Map<string, string[]>();
    const sequences = new Set<string>();
    for (let point = 0; point <= 0x10ffff; point++) {
      if (point >= 0xd800 && point <= 0xdfff) continue;
      const char = String.fromCodePoint(point);
      const folded = foldName(char);
      if (folded !== char && folded.length === 1 && letters.has(folded)) folds.set(folded, [...folds.get(folded) ?? [], char]);
      if (/^[a-z]{2,}$/.test(folded)) sequences.add(folded);
    }
    for (const letter of letters) expect(folds.get(letter)).toEqual([letter.toUpperCase(), ...(LETTER_FOLDS[letter] ? [LETTER_FOLDS[letter]] : [])]);
    expect([...sequences].filter((sequence) => [".env", "pem", "key", "id_rsa", "id_dsa", "id_ecdsa", "id_ed25519", ".netrc", ".npmrc", "credentials"].some((name) => name.includes(sequence)))).toEqual([]);
  });
});
