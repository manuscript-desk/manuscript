import { constants, realpathSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { writableTmpDir } from "../tmp-dir.ts";
import { verifyDeskOut, type DeskOutGrant } from "./out-grant.ts";

// TeX Live 2026 made openin_any a no-op, so pdfTeX, biber and the helpers that restricted shell escape starts read any path that a .tex file names.
// The agent's shell sets this to the jail script, and make then runs latexmk and biber through it.
export const TEX_JAIL_ENV = "MANUSCRIPT_TEX_JAIL";
export const TEX_JAIL_REFUSAL = "A TeX run that the agent starts needs the macOS sandbox-exec jail, which this system does not have.";

// The software that latexmk, pdfTeX and biber load: macOS, the system Perl that biber runs on, and the install folders of Homebrew and MacTeX.
// Homebrew's var folder holds databases and logs, so it stays closed.
export const TEX_SOFTWARE: readonly string[] = [
  "/System", "/bin", "/sbin", "/usr/bin", "/usr/sbin", "/usr/lib", "/usr/libexec", "/usr/share", "/private/var/select", "/Library/Perl",
  "/Library/TeX", "/usr/local/texlive",
  ...["/opt/homebrew", "/usr/local"].flatMap((prefix) => ["bin", "Cellar", "lib", "opt", "share"].map((name) => `${prefix}/${name}`)),
];

// Single device nodes rather than all of /dev, which holds the author's terminals, so a run cannot read what the author types.
export const TEX_DEVICES: readonly string[] = ["/dev/null", "/dev/zero", "/dev/random", "/dev/urandom"];

// The names that the guard hides from the model (SECRET in agent/guard.ts), as POSIX patterns for the last part of a path.
const SECRET_NAMES = ["\\.env(\\.[^/]*)?", "[^/]*\\.pem", "[^/]*\\.key", "id_(rsa|dsa|ecdsa|ed25519)", "\\.netrc", "\\.npmrc", "credentials(\\.[^/]*)?"];
// The guard compares names after foldName, which maps only these code points onto a letter other than its capital.
export const LETTER_FOLDS: Readonly<Record<string, string>> = { i: "\u0131", k: "\u212A", s: "\u017F" };
const casePattern = (pattern: string) => pattern.replace(/[a-z]/g, (letter) =>
  LETTER_FOLDS[letter] ? `(${letter}|${letter.toUpperCase()}|${LETTER_FOLDS[letter]})` : `[${letter}${letter.toUpperCase()}]`);
export const SECRET_NAME_PATTERN = casePattern(SECRET_NAMES.join("|"));

const quote = (file: string) => JSON.stringify(file);
const literalPattern = (text: string) => text.replace(/[\\^$.|?*+()[\]{}]/g, "\\$&");
const PRIVATE_STORAGE_PATTERN = casePattern("\\.manuscript-storage(/.*)?|\\.manuscript-save-[^/]*\\.tmp");

/**
 * A profile that lets a TeX run read only the repository, its own temporary folder, the software and device nodes above and the program it starts, write only the first two, and reach no network.
 * `roots` holds the repository as given and as resolved, because a path such as THESIS_OUT may name it through a link like /var.
 * The last rule wins in a sandbox profile, so the deny of the secret names closes them inside the repository.
 */
export function texJailProfile(roots: readonly string[], tmp: string, program: readonly string[]): string {
  const readable = [...roots, tmp, ...TEX_SOFTWARE];
  const literals = [...program, ...TEX_DEVICES];
  return [
    "(version 1)",
    "(allow default)",
    "(deny file-read* file-write* network*)",
    '(import "dyld-support.sb")',
    `(allow file-read* ${[...readable.map((file) => `(subpath ${quote(file)})`), ...literals.map((file) => `(literal ${quote(file)})`)].join(" ")})`,
    `(allow file-read-metadata ${[...readable, ...literals].map((file) => `(path-ancestors ${quote(file)})`).join(" ")})`,
    `(allow file-write* ${[...roots, tmp].map((file) => `(subpath ${quote(file)})`).join(" ")} (literal "/dev/null"))`,
    ...[PRIVATE_STORAGE_PATTERN, SECRET_NAME_PATTERN].map((pattern) =>
      `(deny file-read* file-write* ${roots.map((root) => `(regex ${quote(`^${literalPattern(root)}/(.*/)?(${pattern})$`)})`).join(" ")})`),
  ].join("\n");
}

// Like execvp, but only absolute PATH entries count, because an empty or relative one would name a folder inside the repository.
async function findProgram(command: string, searchPath: string | undefined): Promise<string> {
  for (const folder of (searchPath ?? "").split(":")) {
    if (!path.isAbsolute(folder)) continue;
    const file = path.join(folder, command);
    try {
      await fs.access(file, constants.X_OK);
      if ((await fs.stat(file)).isFile()) return file;
    } catch { /* The next folder may hold it. */ }
  }
  throw Object.assign(new Error(`spawn ${command} ENOENT`), { code: "ENOENT" });
}

// The sandbox checks each link on the way, so the profile names every hop to the real file.
async function linkChain(file: string): Promise<string[]> {
  const chain = [file];
  for (let hop = 0; hop < 8 && (await fs.lstat(file)).isSymbolicLink(); hop++) {
    file = path.resolve(path.dirname(file), await fs.readlink(file));
    chain.push(file);
  }
  chain.push(await fs.realpath(file));
  return [...new Set(chain)];
}

export interface TexJail {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  /** Removes the run's temporary folder. */
  dispose(): Promise<void>;
}

/** The command line that runs `command` from PATH inside the TeX jail for the repository at `root`, with a temporary folder of its own. */
export async function texJail(root: string, command: string, args: readonly string[], env: NodeJS.ProcessEnv): Promise<TexJail> {
  if (process.platform !== "darwin") throw new Error(TEX_JAIL_REFUSAL);
  const program = await findProgram(command, env.PATH);
  const [realRoot, chain] = await Promise.all([fs.realpath(root), linkChain(program)]);
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(await writableTmpDir(), "tex-jail-")));
  // kpathsea expands $NAME in a file name and lets a variable override texmf.cnf, so a run sees no variable of the caller but PATH and THESIS_OUT, and shell_escape=f stops restricted shell escape and its kpsewhich -var-value.
  const fixed: Record<string, string | undefined> = { PATH: env.PATH ?? "/usr/bin:/bin", HOME: tmp, TMPDIR: tmp, LANG: "en_US.UTF-8", THESIS_OUT: env.THESIS_OUT, shell_escape: "f" };
  return {
    command: "/usr/bin/sandbox-exec",
    args: ["-p", texJailProfile([...new Set([path.resolve(root), realRoot])], tmp, chain), program, ...args],
    env: fixed as NodeJS.ProcessEnv,
    dispose: () => fs.rm(tmp, { recursive: true, force: true }),
  };
}

export async function texJailForDesk(root: string, args: readonly string[], env: NodeJS.ProcessEnv, grant: DeskOutGrant): Promise<TexJail> {
  if (process.platform !== "darwin") throw new Error(TEX_JAIL_REFUSAL);
  const realRoot = realpathSync.native(root);
  const program = await findProgram("latexmk", env.PATH);
  const chain = await linkChain(program);
  const out = await verifyDeskOut(realRoot, grant);
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(await writableTmpDir(), "tex-jail-")));
  const roots = [...new Set([path.resolve(root), realRoot])];
  const denyNames = (bases: readonly string[], pattern: string) => bases
    .map((base) => `(regex ${quote(`^${literalPattern(base)}/(.*/)?(${pattern})$`)})`).join(" ");
  const profile = [
    texJailProfile(roots, tmp, chain),
    `(deny file-read* file-write* ${denyNames(roots, casePattern("\\.manuscript(/.*)?"))})`,
    `(allow file-read* file-write* (subpath ${quote(out)}))`,
    `(allow file-read-metadata (path-ancestors ${quote(out)}))`,
    ...[PRIVATE_STORAGE_PATTERN, SECRET_NAME_PATTERN].map((pattern) =>
      `(deny file-read* file-write* ${denyNames([...roots, out], pattern)})`),
  ].join("\n");
  const fixed: Record<string, string> = { PATH: env.PATH ?? "/usr/bin:/bin", HOME: tmp, TMPDIR: tmp, LANG: "en_US.UTF-8", THESIS_OUT: out, shell_escape: "f" };
  return {
    command: "/usr/bin/sandbox-exec",
    args: ["-p", profile, program, ...args],
    env: fixed as NodeJS.ProcessEnv,
    dispose: () => fs.rm(tmp, { recursive: true, force: true }),
  };
}
