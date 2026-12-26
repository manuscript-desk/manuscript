import { describe, expect, it } from 'vitest'

import { INITIAL_MERGE, mergeReducer, projected, type MergeState } from './merge.ts'
import { card, snap } from './test-helpers.ts'

const NOW = '2026-11-23T10:00:00.000Z'
const run = (state: MergeState, ...actions: Parameters<typeof mergeReducer>[1][]) => actions.reduce(mergeReducer, state)

describe('merge', () => {
  it('ignores a snapshot whose seq is not greater', () => {
    const a = snap({ seq: 5, rev: 'a' })
    const s = run(INITIAL_MERGE, { type: 'snapshot', snapshot: a }, { type: 'snapshot', snapshot: snap({ seq: 5, rev: 'b' }) }, { type: 'snapshot', snapshot: snap({ seq: 4, rev: 'c' }) })
    expect(s.server?.rev).toBe('a')
    expect(run(s, { type: 'snapshot', snapshot: snap({ seq: 6, rev: 'd' }) }).server?.rev).toBe('d')
  })

  it('keeps a pending move on top of an incoming snapshot', () => {
    let s = run(INITIAL_MERGE, { type: 'snapshot', snapshot: snap({ seq: 1 }) })
    s = run(s, { type: 'pend', pending: { id: 1, ops: [{ op: 'move', node: 'sticky:a', x: 10.4, y: 20.6 }] } })
    s = run(s, { type: 'snapshot', snapshot: snap({ seq: 2, board: { ...snap().board, layout: { 'sticky:a': { x: 0, y: 0 } } } }) })
    expect(projected(s, NOW)?.board.layout['sticky:a']).toEqual({ x: 10, y: 21 })
    s = run(s, { type: 'settle', id: 1, snapshot: snap({ seq: 3, board: { ...snap().board, layout: { 'sticky:a': { x: 10, y: 21 } } } }) })
    expect(s.pending).toHaveLength(0)
    expect(projected(s, NOW)?.board.layout['sticky:a']).toEqual({ x: 10, y: 21 })
  })

  it('keeps pending typing in a sticky and a card field', () => {
    const base = snap({
      board: { ...snap().board, stickies: [{ id: 'a', text: 'old', tint: 'yellow' }] },
      cards: [card({ id: 'c', title: 'Old' })],
    })
    let s = run(INITIAL_MERGE, { type: 'snapshot', snapshot: base })
    s = run(s, {
      type: 'pend',
      pending: { id: 1, ops: [{ op: 'edit-sticky', id: 'a', text: 'new' }, { op: 'edit-card', id: 'c', fields: { title: 'New' } }] },
    })
    s = run(s, { type: 'snapshot', snapshot: { ...base, seq: 2, cards: [card({ id: 'c', title: 'Agent title' })] } })
    const p = projected(s, NOW)!
    expect(p.board.stickies[0].text).toBe('new')
    expect(p.cards[0].title).toBe('New')
  })

  it('drops a failed edit when it settles without a snapshot', () => {
    let s = run(INITIAL_MERGE, { type: 'snapshot', snapshot: snap() })
    s = run(s, { type: 'pend', pending: { id: 1, ops: [{ op: 'move', node: 'sticky:a', x: 5, y: 5 }] } })
    s = run(s, { type: 'settle', id: 1 })
    expect(projected(s, NOW)?.board.layout).toEqual({})
  })

  it('applies the ops idempotently when the push arrives before the ack', () => {
    const op = { op: 'add-sticky', id: 'a', text: 'x', tint: 'blue' } as const
    let s = run(INITIAL_MERGE, { type: 'snapshot', snapshot: snap() }, { type: 'pend', pending: { id: 1, ops: [op] } })
    s = run(s, { type: 'snapshot', snapshot: snap({ seq: 2, board: { ...snap().board, stickies: [{ id: 'a', text: 'x', tint: 'blue' }] } }) })
    expect(projected(s, NOW)?.board.stickies).toHaveLength(1)
  })

  it('hiding an experiment removes its layout and edges', () => {
    const board = {
      ...snap().board,
      layout: { 'exp:a': { x: 1, y: 1 }, 'sticky:s': { x: 2, y: 2 } },
      edges: [{ id: 'e', source: 'exp:a', target: 'sticky:s', sourceHandle: null, targetHandle: null, label: '' }],
    }
    let s = run(INITIAL_MERGE, { type: 'snapshot', snapshot: snap({ board }) })
    s = run(s, { type: 'pend', pending: { id: 1, ops: [{ op: 'hide-experiment', experimentId: 'a' }] } })
    const p = projected(s, NOW)!
    expect(p.board.hidden).toEqual(['a'])
    expect(p.board.layout).toEqual({ 'sticky:s': { x: 2, y: 2 } })
    expect(p.board.edges).toEqual([])
  })

  it('projects add-card with the idea defaults', () => {
    let s = run(INITIAL_MERGE, { type: 'snapshot', snapshot: snap() })
    s = run(s, { type: 'pend', pending: { id: 1, ops: [{ op: 'add-card', card: { id: 'x', title: 'X', lane: 'bilayer-sweep' } }] } })
    expect(projected(s, NOW)?.cards[0]).toMatchObject({ id: 'x', status: 'idea', spec: null, created: NOW, question: '' })
  })
})
