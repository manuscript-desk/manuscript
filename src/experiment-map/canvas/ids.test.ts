import { describe, expect, it } from 'vitest'
import { uniqueId } from './ids.ts'

function referenceUniqueId(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base
  for (let n = 2; ; n++) {
    const suffix = '-' + n
    const id = base.slice(0, 64 - suffix.length).replace(/-+$/, '') + suffix
    if (!taken.has(id)) return id
  }
}

describe('uniqueId', () => {
  it('matches the reference linear scan across add-only sequences and long bases', () => {
    const bases = ['alpha', 'beta', 'a'.repeat(64), 'long-base-' + 'x'.repeat(54)]
    const taken = new Set<string>()
    const refTaken = new Set<string>()
    let seed = 42
    const next = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 0x100000000)

    for (let i = 0; i < 500; i++) {
      const base = bases[Math.floor(next() * bases.length)]
      const actual = uniqueId(base, taken)
      const expected = referenceUniqueId(base, refTaken)
      expect(actual).toBe(expected)
      expect(actual.length).toBeLessThanOrEqual(64)
      taken.add(actual)
      refTaken.add(expected)
    }
  })

  it('stays idempotent when callers do not insert the returned id into taken', () => {
    const taken = new Set(['dup', 'dup-2'])
    expect(uniqueId('dup', taken)).toBe('dup-3')
    expect(uniqueId('dup', taken)).toBe('dup-3')
    taken.add('dup-3')
    expect(uniqueId('dup', taken)).toBe('dup-4')
  })

  it('allocates 5,000 duplicate ids in O(n) Set.has probes rather than O(n^2)', () => {
    class CountingSet extends Set<string> {
      probes = 0
      override has(value: string): boolean {
        this.probes++
        return super.has(value)
      }
    }
    const counted = new CountingSet()
    for (let i = 0; i < 5_000; i++) {
      counted.add(uniqueId('repeated', counted))
    }
    expect(counted.size).toBe(5_000)
    expect(counted.probes).toBeLessThan(50_000)
  })
})
