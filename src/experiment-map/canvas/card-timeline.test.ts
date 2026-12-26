import { describe, expect, it } from 'vitest'

import { cardMonth } from './card-timeline.ts'
import { slugify, uniqueId } from './ids.ts'
import { card, recorded } from './test-helpers.ts'
import { layoutTimeline } from '../domain/timeline-layout.ts'
import type { Run } from './types.ts'

const run = (started: string, finished: string | null): Run => ({
  sha: 'abc1234',
  app_id: started,
  spec_hash: 'h',
  started,
  finished,
  outcome: finished ? 'succeeded' : 'running',
  results_path: 'r',
  metrics: {},
  counts: {},
})

describe('cardMonth', () => {
  it('puts idea, proposed and approved cards in Next', () => {
    for (const status of ['idea', 'proposed', 'approved'] as const) expect(cardMonth(card({ id: 'a', status }))).toBeNull()
  })
  it('uses the latest run start for running cards', () => {
    const c = card({ id: 'a', status: 'running', runs: [run('2026-09-01T00:00:00Z', '2026-09-02T00:00:00Z'), run('2026-11-02T00:00:00Z', null)] })
    expect(cardMonth(c)).toBe('2026-11')
  })
  it('uses the latest finish for a verdict, or updated without runs', () => {
    const c = card({ id: 'a', status: 'pass', runs: [run('2026-08-30T00:00:00Z', '2026-09-02T00:00:00Z'), run('2026-09-05T00:00:00Z', '2026-10-01T00:00:00Z')] })
    expect(cardMonth(c)).toBe('2026-10')
    expect(cardMonth(card({ id: 'b', status: 'void', updated: '2026-07-04T00:00:00Z' }))).toBe('2026-07')
  })
})

describe('timeline layout with cards', () => {
  const o = { itemWidth: 100, itemHeight: 30, gap: 4, rowsPerLane: 3, minMonthWidth: 40, breakWidth: 80, collapseEmptyRunOf: 3, lanePadding: 4, headerHeight: 20 }
  const lanes = [{ id: 'one' }, { id: 'two' }]

  it('adds a Next column after the last month and reaches the current month', () => {
    const L = layoutTimeline(
      [
        { key: 'exp:a', lane: 'one', month: '2026-01' },
        { key: 'card:b', lane: 'two', month: null },
      ],
      o,
      lanes,
      '2026-11',
    )
    const kinds = L.columns.map((c) => c.kind)
    expect(kinds.at(-1)).toBe('next')
    expect(L.columns.some((c) => c.kind === 'month' && c.month === '2026-11')).toBe(true)
    const next = L.columns.at(-1)!
    expect(L.placements.get('card:b')!.x).toBeGreaterThanOrEqual(next.x)
    expect(L.placements.get('exp:a')!.x).toBeLessThan(next.x)
  })

  it('keeps equal ids from a chapter experiment and a card apart', () => {
    const L = layoutTimeline(
      [
        { key: 'exp:same', lane: 'one', month: '2026-01' },
        { key: 'card:same', lane: 'one', month: '2026-01' },
      ],
      o,
      lanes,
    )
    expect(L.placements.size).toBe(2)
  })

  it('makes ids from titles', () => {
    expect(slugify('Does LoRA beat frozen?')).toBe('does-lora-beat-frozen')
    expect(slugify('!!!')).toBe('experiment')
    expect(slugify('a'.repeat(80))).toHaveLength(50)
    expect(uniqueId('x', new Set(['x', 'x-2']))).toBe('x-3')
  })
})

it('places a recorded result by its completion date regardless of later notes', () => {
  expect(cardMonth(recorded())).toBe('2024-02')
})
