import { realpathSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import type { Storage } from "../workspace/index.ts";

declare const brand: unique symbol;
export type DeskOutGrant = Readonly<{ outDir: string; [brand]: true }>;

const grants = new WeakMap<DeskOutGrant, { root: string; dev: number; ino: number }>();
const unsafe = () => new Error("The LaTeX output cache is not a private directory.");
const contains = (parent: string, file: string) => {
  const relative = path.relative(parent, file);
  return relative === "" || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep));
};

async function verify(outDir: string) {
  const uid = process.getuid?.();
  let current = path.parse(outDir).root;
  if (uid === undefined || !current || path.normalize(outDir) !== outDir) throw unsafe();
  for (const part of outDir.slice(current.length).split(path.sep)) {
    current = path.join(current, part);
    const stat = await fs.lstat(current);
    if (!stat.isDirectory() || (stat.uid !== uid && stat.uid !== 0) ||
        ((stat.mode & 0o022) !== 0 && (stat.mode & 0o1000) === 0)) throw unsafe();
    if (current === outDir) {
      if (stat.uid !== uid || (stat.mode & 0o7777) !== 0o700 || realpathSync.native(outDir) !== outDir) throw unsafe();
      return stat;
    }
  }
  throw unsafe();
}

export async function grantDeskOut(storage: Storage): Promise<DeskOutGrant> {
  const root = realpathSync.native(storage.root);
  const outDir = storage.cache.dir("latex/out");
  const cache = storage.cacheDir;
  if (storage.cache.base !== cache || outDir !== path.join(cache, "latex", "out") ||
      contains(cache, root) || contains(cache, storage.dataDir) || contains(storage.dataDir, cache) ||
      (contains(root, cache) && !contains(path.join(root, ".manuscript", "cache"), cache))) throw unsafe();
  const { dev, ino } = await verify(outDir);
  const grant = Object.freeze({ outDir }) as DeskOutGrant;
  grants.set(grant, { root, dev, ino });
  return grant;
}

export async function verifyDeskOut(realRoot: string, grant: DeskOutGrant): Promise<string> {
  const expected = grants.get(grant);
  if (!expected || realRoot !== expected.root) throw unsafe();
  const { dev, ino } = await verify(grant.outDir);
  if (dev !== expected.dev || ino !== expected.ino) throw unsafe();
  return grant.outDir;
}
