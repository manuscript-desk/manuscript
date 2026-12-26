export function slugify(title: string): string {
  const slug = title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50)
    .replace(/-+$/, '')
  return slug || 'experiment'
}

// Callers build each `taken` set monotonically (add-only); caching the last
// tried suffix per base avoids O(n^2) scans on repeated titles.
const nextSuffix = new WeakMap<ReadonlySet<string>, Map<string, number>>()

export function uniqueId(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base
  let counters = nextSuffix.get(taken)
  if (!counters) {
    counters = new Map()
    nextSuffix.set(taken, counters)
  }
  for (let n = counters.get(base) ?? 2; ; n++) {
    const suffix = '-' + n
    const id = base.slice(0, 64 - suffix.length).replace(/-+$/, '') + suffix
    if (!taken.has(id)) {
      counters.set(base, n)
      return id
    }
  }
}

export function randomStickyId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(4))
  return `n-${[...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')}`
}

export function edgeId(source: string, sourceHandle: string | null, target: string, targetHandle: string | null): string {
  return `xy-edge__${source}${sourceHandle ?? ''}-${target}${targetHandle ?? ''}`
}
