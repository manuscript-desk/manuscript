import fsSync from "node:fs";
import path from "node:path";

const fold = (name: string): string => name.normalize("NFD").toUpperCase().toLowerCase();

function nearest(p: string): { id: string; existing: string; missing: string[] } {
  const missing: string[] = [];
  let at = path.resolve(p);
  let hops = 0;
  for (;;) {
    try {
      const { dev, ino } = fsSync.statSync(at, { bigint: true });
      return { id: `${dev}:${ino}`, existing: at, missing };
    } catch {
      const target = hops++ < MAX_HOPS ? danglingTarget(at) : null;
      if (target !== null) {
        at = target;
        continue;
      }
      const parent = path.dirname(at);
      if (parent === at) return { id: at, existing: at, missing };
      missing.unshift(fold(path.basename(at)));
      at = parent;
    }
  }
}

const MAX_HOPS = 40;

function danglingTarget(at: string): string | null {
  try {
    if (!fsSync.lstatSync(at).isSymbolicLink()) return null;
    return path.resolve(path.dirname(at), fsSync.readlinkSync(at));
  } catch {
    return null;
  }
}

export function sameFolder(a: string, b: string): boolean {
  if (path.resolve(a) === path.resolve(b)) return true;
  const first = nearest(a);
  const second = nearest(b);
  return first.id === second.id && first.missing.join("/") === second.missing.join("/");
}

export function insideFolder(child: string, parent: string): boolean {
  if (sameFolder(child, parent)) return true;
  const inner = nearest(child);
  const outer = nearest(parent);
  if (inner.id === outer.id) {
    return outer.missing.every((part, index) => part === inner.missing[index]);
  }
  if (outer.missing.length) return false;
  try {
    let at = fsSync.realpathSync.native(inner.existing);
    while (path.dirname(at) !== at) {
      at = path.dirname(at);
      const { dev, ino } = fsSync.statSync(at, { bigint: true });
      if (`${dev}:${ino}` === outer.id) return true;
    }
  } catch {
    return false;
  }
  return false;
}
