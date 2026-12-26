import { describe, expect, it } from 'vitest'

import { oldBoardToItems, oldBoardToOps, type OldBoardContext } from './old-board.ts'

const ctx: OldBoardContext = {
  experimentIds: new Set(['a', 'b', 'c']),
  hidden: [],
  cardIds: new Set(['taken']),
  stickyIds: new Set(),
  edgeIds: new Set(),
}

const saved = {
  nodes: [
    { id: 'exp:a', type: 'experiment', position: { x: 10.2, y: 20 }, data: { experimentId: 'a' } },
    { id: 'note:abc-123', type: 'note', position: { x: 1, y: 2 }, data: { text: 'hello', tint: 'pink' } },
    { id: 'planned:u1', type: 'planned', position: { x: 3, y: 4 }, data: { title: 'Taken', question: 'q', dataset: 'd', model: 'm' } },
    { id: 'planned:u2', type: 'planned', position: { x: 5, y: 6 }, data: { title: '  ', question: '' } },
  ],
  edges: [
    { id: 'old1', source: 'exp:a', target: 'note:abc-123', sourceHandle: 'right', targetHandle: 'left', label: 'because' },
    { id: 'old2', source: 'exp:a', target: 'planned:u2', sourceHandle: null, targetHandle: null, label: '' },
  ],
}

describe('oldBoardToOps', () => {
  const ops = oldBoardToOps(saved, ctx)!

  it('maps notes, planned nodes and positions', () => {
    expect(ops).toContainEqual({ op: 'add-sticky', id: 'n-abc-123', text: 'hello', tint: 'pink' })
    expect(ops).toContainEqual({ op: 'add-card', card: { id: 'taken-2', title: 'Taken', lane: 'other', question: 'q', dataset: 'd', model: 'm' } })
    expect(ops).toContainEqual({ op: 'move', node: 'exp:a', x: 10.2, y: 20 })
    expect(ops).toContainEqual({ op: 'move', node: 'sticky:n-abc-123', x: 1, y: 2 })
    expect(ops).toContainEqual({ op: 'move', node: 'card:taken-2', x: 3, y: 4 })
  })

  it('skips planned nodes without a title and their edges', () => {
    expect(ops.filter((o) => o.op === 'add-card')).toHaveLength(1)
    expect(ops.filter((o) => o.op === 'add-edge')).toHaveLength(1)
  })

  it('hides chapter experiments missing from the saved board', () => {
    expect(ops.filter((o) => o.op === 'hide-experiment')).toEqual([
      { op: 'hide-experiment', experimentId: 'b' },
      { op: 'hide-experiment', experimentId: 'c' },
    ])
  })

  it('maps edges to the new node ids', () => {
    const edge = ops.find((o) => o.op === 'add-edge')
    expect(edge).toMatchObject({ edge: { source: 'exp:a', target: 'sticky:n-abc-123', sourceHandle: 'right', targetHandle: 'left', label: 'because' } })
  })

  it('adds nodes before it moves or connects them', () => {
    const at = (k: string) => ops.findIndex((o) => o.op === k)
    expect(at('add-sticky')).toBeLessThan(at('move'))
    expect(at('move')).toBeLessThan(at('add-edge'))
  })

  it('shows a saved experiment that is hidden now, and returns null for junk', () => {
    const shown = oldBoardToOps(saved, { ...ctx, hidden: ['a'] })!
    expect(shown[0]).toEqual({ op: 'show-experiment', experimentId: 'a' })
    expect(oldBoardToOps('x', ctx)).toBeNull()
    expect(oldBoardToOps({}, ctx)).toBeNull()
  })
})

describe('oldBoardToItems', () => {
  const items = oldBoardToItems(saved, ctx)!

  it('groups each node with its own move', () => {
    const sticky = items.find((i) => i.label === 'note')!
    expect(sticky).toMatchObject({ kind: 'node', node: 'sticky:n-abc-123' })
    expect(sticky.add.map((o) => o.op)).toEqual(['add-sticky'])
    expect(sticky.move).toEqual([{ op: 'move', node: 'sticky:n-abc-123', x: 1, y: 2 }])
  })

  it('names the nodes an edge needs and gives each hide its own item', () => {
    expect(items.find((i) => i.kind === 'edge')?.needs).toEqual(['exp:a', 'sticky:n-abc-123'])
    expect(items.filter((i) => i.kind === 'hide')).toHaveLength(2)
  })

  it('flattens to the same ops as the one-batch import', () => {
    expect(oldBoardToItems('x', ctx)).toBeNull()
    expect(items.flatMap((i) => [...i.add, ...i.move]).length).toBe(oldBoardToOps(saved, ctx)!.length)
  })
})
