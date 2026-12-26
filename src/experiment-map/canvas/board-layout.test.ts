import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { appRoot } from '@/lib/app-root'
import { CARD_SIZE, EXPERIMENT_SIZE, LANE_WIDTH, NOTE_SIZE, ROW_GAP, laneGrid, nodePositions, shownExperiments } from './board-layout.ts'
import { mergedLanes } from './lanes.ts'
import { card, snap } from './test-helpers.ts'
import { nodeId } from './types.ts'
import { loadChapter } from '../chapter/source.ts'

const chapter = await loadChapter(path.join(appRoot(), 'examples/minimal-thesis'))
const { experiments, lanes: chapterLanes } = chapter
const primaryLane = chapterLanes[0].id

describe('default positions', () => {
  it('puts chapter experiments first and then cards in created order, per lane column', () => {
    const s = snap({
      cards: [
        card({ id: 'late', lane: primaryLane, created: '2026-11-22T00:00:00Z' }),
        card({ id: 'early', lane: primaryLane, created: '2026-11-21T00:00:00Z' }),
      ],
    })
    const lanes = mergedLanes(chapter, s)
    const grid = laneGrid(chapter, s, lanes)
    const x = lanes.findIndex((l) => l.id === primaryLane) * LANE_WIDTH
    const inLane = experiments.filter((e) => e.lane === primaryLane).length
    const first = grid.get(nodeId.card('early'))!
    expect(first).toEqual({ x, y: inLane * (EXPERIMENT_SIZE.height + ROW_GAP) })
    expect(grid.get(nodeId.card('late'))).toEqual({ x, y: first.y + CARD_SIZE.height + ROW_GAP })
  })

  it('puts cards of a board lane in the column after the chapter lanes', () => {
    const s = snap({
      board: { ...snap().board, lanes: [{ id: 'plan', label: 'Plan', summary: '' }] },
      cards: [card({ id: 'p', lane: 'plan' })],
    })
    const lanes = mergedLanes(chapter, s)
    expect(lanes.at(-1)?.id).toBe('plan')
    expect(laneGrid(chapter, s, lanes).get('card:p')).toEqual({ x: (lanes.length - 1) * LANE_WIDTH, y: 0 })
  })

  it('skips hidden experiments and keeps saved layout', () => {
    const id = experiments[0].id
    const s = snap({ board: { ...snap().board, hidden: [id], layout: { [nodeId.experiment(experiments[1].id)]: { x: 7, y: 9 } } } })
    const pos = nodePositions(chapter, s, mergedLanes(chapter, s))
    expect(pos.has(nodeId.experiment(id))).toBe(false)
    expect(pos.get(nodeId.experiment(experiments[1].id))).toEqual({ x: 7, y: 9 })
    expect(shownExperiments(chapter, s)).toHaveLength(experiments.length - 1)
  })

  it('places a sticky without layout right of the lanes and stacks the next one', () => {
    const s = snap({ board: { ...snap().board, stickies: [{ id: 'a', text: '', tint: 'yellow' }, { id: 'b', text: '', tint: 'yellow' }] } })
    const lanes = mergedLanes(chapter, s)
    const pos = nodePositions(chapter, s, lanes)
    const a = pos.get('sticky:a')!
    expect(a.x).toBeGreaterThan(lanes.length * LANE_WIDTH - 1)
    expect(a.y).toBe(0)
    expect(pos.get('sticky:b')!.y).toBe(NOTE_SIZE.height + 16)
  })

  it('shows the Other lane only when something uses it', () => {
    expect(mergedLanes(chapter, snap()).some((l) => l.id === 'other')).toBe(false)
    const s = snap({ cards: [card({ id: 'o', lane: 'other' })] })
    const lanes = mergedLanes(chapter, s)
    expect(lanes[chapterLanes.length].id).toBe('other')
  })
})

it('keeps chapter lanes once and drops positions for experiments the author removed', () => {
  const oldLane = { id: 'barriers', label: 'Older label', summary: '' }
  const live = { ...chapter, lanes: [...chapter.lanes, { ...oldLane, label: 'Barriers' }] }
  const board = { ...snap().board, hidden: ['old-name'], lanes: [oldLane], layout: { 'exp:old-name': { x: 1, y: 2 } } }
  const s = snap({ board })
  const lanes = mergedLanes(live, s)
  expect(lanes.filter((l) => l.id === 'barriers').map((l) => l.label)).toEqual(['Barriers'])
  expect(nodePositions(live, s, lanes).has('exp:old-name')).toBe(false)
})
