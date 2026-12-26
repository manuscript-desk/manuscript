import type { ChapterSnapshot } from '../../chapter/types.ts'
import type { Edge, Node } from '@xyflow/react'

import { LANE_LABEL_GAP, LANE_LABEL_SIZE, LANE_WIDTH, nodePositions, shownExperiments } from '@/experiment-map/canvas/board-layout.ts'
import { cardLane } from '@/experiment-map/canvas/lanes.ts'
import { nodeId, type CanvasSnapshot, type Lane, type Tint } from '@/experiment-map/canvas/types.ts'

export {
  CARD_SIZE,
  EXPERIMENT_SIZE,
  LANE_LABEL_GAP,
  LANE_LABEL_SIZE,
  LANE_WIDTH,
  NOTE_SIZE,
} from '@/experiment-map/canvas/board-layout.ts'

export const VIEWPORT_KEY = 'experiment-map/viewport/v2'

export type ExperimentNode = Node<{ experimentId: string }, 'experiment'>
export type CardNode = Node<{ cardId: string }, 'card'>
export type StickyNode = Node<{ stickyId: string; text: string; tint: Tint }, 'sticky'>
export type LaneNode = Node<{ label: string; count: number }, 'lane'>
export type BoardNode = ExperimentNode | CardNode | StickyNode | LaneNode
export type FlowEdge = Edge<{ label: string }, 'labelled'>

export function buildNodes(chapter: ChapterSnapshot, snapshot: CanvasSnapshot, lanes: readonly Lane[]): BoardNode[] {
  const positions = nodePositions(chapter, snapshot, lanes)
  const counts = new Map<string, number>()
  const bump = (lane: string) => counts.set(lane, (counts.get(lane) ?? 0) + 1)

  const experiments: ExperimentNode[] = shownExperiments(chapter, snapshot).map((x) => {
    bump(x.lane)
    const id = nodeId.experiment(x.id)
    return { id, type: 'experiment', position: positions.get(id)!, data: { experimentId: x.id } }
  })
  const cards: CardNode[] = snapshot.cards.map((c) => {
    bump(cardLane(c, lanes))
    const id = nodeId.card(c.id)
    return { id, type: 'card', position: positions.get(id)!, data: { cardId: c.id }, deletable: false }
  })
  const stickies: StickyNode[] = snapshot.board.stickies.map((s) => {
    const id = nodeId.sticky(s.id)
    return { id, type: 'sticky', position: positions.get(id)!, data: { stickyId: s.id, text: s.text, tint: s.tint } }
  })
  const laneNodes: LaneNode[] = lanes.map((l, i) => ({
    id: `lane:${l.id}`,
    type: 'lane',
    position: { x: i * LANE_WIDTH, y: -(LANE_LABEL_SIZE.height + LANE_LABEL_GAP) },
    data: { label: l.label, count: counts.get(l.id) ?? 0 },
    draggable: false,
    selectable: false,
    connectable: false,
    deletable: false,
    focusable: false,
  }))
  return [...laneNodes, ...experiments, ...cards, ...stickies]
}

export function buildEdges(snapshot: CanvasSnapshot, nodes: readonly BoardNode[]): FlowEdge[] {
  const ids = new Set(nodes.map((n) => n.id))
  return snapshot.board.edges
    .filter((e) => ids.has(e.source) && ids.has(e.target))
    .map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      sourceHandle: e.sourceHandle,
      targetHandle: e.targetHandle,
      type: 'labelled',
      data: { label: e.label },
    }))
}

export function mergeNodes(prev: readonly BoardNode[], next: readonly BoardNode[], dragging: ReadonlySet<string>): BoardNode[] {
  const old = new Map(prev.map((n) => [n.id, n]))
  return next.map((n) => {
    const p = old.get(n.id)
    if (!p) return n
    return { ...p, ...n, position: dragging.has(n.id) ? p.position : n.position } as BoardNode
  })
}

export function mergeEdges(prev: readonly FlowEdge[], next: readonly FlowEdge[]): FlowEdge[] {
  const old = new Map(prev.map((e) => [e.id, e]))
  return next.map((e) => ({ ...old.get(e.id), ...e }))
}
