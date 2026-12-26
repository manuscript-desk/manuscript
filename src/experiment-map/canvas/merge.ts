import type { BoardEdge, Canvas, CanvasSnapshot, Card, Op } from './types.ts'

export interface Pending {
  id: number
  ops: Op[]
}

export interface MergeState {
  server: CanvasSnapshot | null
  pending: Pending[]
}

export type MergeAction =
  | { type: 'snapshot'; snapshot: CanvasSnapshot }
  | { type: 'pend'; pending: Pending }
  | { type: 'settle'; id: number; snapshot?: CanvasSnapshot | null }

export const INITIAL_MERGE: MergeState = { server: null, pending: [] }

export function acceptSnapshot(current: CanvasSnapshot | null, incoming: CanvasSnapshot | null | undefined): CanvasSnapshot | null {
  if (!incoming) return current
  if (!current || incoming.seq > current.seq) return incoming
  return current
}

export function mergeReducer(state: MergeState, action: MergeAction): MergeState {
  switch (action.type) {
    case 'snapshot':
      return { ...state, server: acceptSnapshot(state.server, action.snapshot) }
    case 'pend':
      return { ...state, pending: [...state.pending, action.pending] }
    case 'settle':
      return { server: acceptSnapshot(state.server, action.snapshot), pending: state.pending.filter((p) => p.id !== action.id) }
  }
}

const without = <T>(xs: T[], keep: (x: T) => boolean) => (xs.every(keep) ? xs : xs.filter(keep))

function dropNode(canvas: Canvas, node: string): Canvas {
  const layout = { ...canvas.board.layout }
  delete layout[node]
  const edges = canvas.board.edges.filter((e) => e.source !== node && e.target !== node)
  return { ...canvas, board: { ...canvas.board, layout, edges } }
}

function mapCard(canvas: Canvas, id: string, change: (c: Card) => Card): Canvas {
  return { ...canvas, cards: canvas.cards.map((c) => (c.id === id ? change(c) : c)) }
}

function mapEdge(canvas: Canvas, id: string, change: (e: BoardEdge) => BoardEdge): Canvas {
  return { ...canvas, board: { ...canvas.board, edges: canvas.board.edges.map((e) => (e.id === id ? change(e) : e)) } }
}

export function projectOp(canvas: Canvas, op: Op, now: string): Canvas {
  const { board } = canvas
  switch (op.op) {
    case 'move':
      return { ...canvas, board: { ...board, layout: { ...board.layout, [op.node]: { x: Math.round(op.x), y: Math.round(op.y) } } } }
    case 'show-experiment':
      return { ...canvas, board: { ...board, hidden: without(board.hidden, (id) => id !== op.experimentId) } }
    case 'hide-experiment': {
      const hidden = board.hidden.includes(op.experimentId) ? board.hidden : [...board.hidden, op.experimentId]
      return dropNode({ ...canvas, board: { ...board, hidden } }, `exp:${op.experimentId}`)
    }
    case 'add-sticky':
      if (board.stickies.some((s) => s.id === op.id)) return canvas
      return { ...canvas, board: { ...board, stickies: [...board.stickies, { id: op.id, text: op.text, tint: op.tint }] } }
    case 'edit-sticky':
      return {
        ...canvas,
        board: {
          ...board,
          stickies: board.stickies.map((s) =>
            s.id === op.id ? { ...s, text: op.text ?? s.text, tint: op.tint ?? s.tint } : s,
          ),
        },
      }
    case 'delete-sticky':
      return dropNode({ ...canvas, board: { ...board, stickies: without(board.stickies, (s) => s.id !== op.id) } }, `sticky:${op.id}`)
    case 'add-edge':
      if (board.edges.some((e) => e.id === op.edge.id)) return canvas
      return { ...canvas, board: { ...board, edges: [...board.edges, op.edge] } }
    case 'label-edge':
      return mapEdge(canvas, op.id, (e) => ({ ...e, label: op.label }))
    case 'delete-edge':
      return { ...canvas, board: { ...board, edges: without(board.edges, (e) => e.id !== op.id) } }
    case 'add-lane':
      if (board.lanes.some((l) => l.id === op.lane.id)) return canvas
      return { ...canvas, board: { ...board, lanes: [...board.lanes, op.lane] } }
    case 'reset-board':
      return { ...canvas, board: { ...board, hidden: [], layout: {}, stickies: [], edges: [] } }
    case 'add-card': {
      if (canvas.cards.some((c) => c.id === op.card.id)) return canvas
      const { id, title, lane, question = '', dataset = '', model = '' } = op.card
      const card: Card = {
        id,
        title,
        lane,
        status: 'idea',
        question,
        dataset,
        model,
        spec: null,
        approval: null,
        runs: [],
        log: [],
        created: now,
        updated: now,
      }
      return { ...canvas, cards: [...canvas.cards, card] }
    }
    case 'edit-card':
      return mapCard(canvas, op.id, (c) => c.kind === 'recorded' ? c : ({ ...c, ...op.fields }))
    default:
      return canvas
  }
}

export function projectOps(canvas: Canvas, ops: readonly Op[], now: string): Canvas {
  return ops.reduce((c, op) => projectOp(c, op, now), canvas)
}

export function projected(state: MergeState, now: string): CanvasSnapshot | null {
  const { server } = state
  if (!server) return null
  if (state.pending.length === 0) return server
  const canvas = state.pending.reduce<Canvas>((c, p) => projectOps(c, p.ops, now), { board: server.board, cards: server.cards })
  return { ...server, board: canvas.board, cards: canvas.cards }
}
