import type { ChapterSnapshot } from '../chapter/types.ts'
import { cardLane } from './lanes.ts'
import { nodeId, type Canvas, type Lane, type Point } from './types.ts'

export const LANE_WIDTH = 300
export const EXPERIMENT_SIZE = { width: 270, height: 124 }
export const CARD_SIZE = { width: 270, height: 200 }
export const NOTE_SIZE = { width: 200, height: 120 }
export const ROW_GAP = 12
export const LANE_LABEL_SIZE = { width: 270, height: 32 }
export const LANE_LABEL_GAP = 12
const STICKY_GAP = 16
const STICKY_MARGIN = 40

export function shownExperiments(chapter: ChapterSnapshot, canvas: Pick<Canvas, 'board'>) {
  const hidden = new Set(canvas.board.hidden)
  return chapter.experiments.filter((x) => !hidden.has(x.id))
}

export function laneGrid(chapter: ChapterSnapshot, canvas: Canvas, lanes: readonly Lane[]): Map<string, Point> {
  const column = new Map(lanes.map((l, i) => [l.id, i]))
  const bottoms = new Map<string, number>()
  const out = new Map<string, Point>()
  const place = (id: string, lane: string, height: number) => {
    const x = (column.get(lane) ?? column.get('other') ?? 0) * LANE_WIDTH
    const y = bottoms.get(lane) ?? 0
    bottoms.set(lane, y + height + ROW_GAP)
    out.set(id, { x, y })
  }
  for (const x of shownExperiments(chapter, canvas)) place(nodeId.experiment(x.id), x.lane, EXPERIMENT_SIZE.height)
  const cards = [...canvas.cards].sort((a, b) => a.created.localeCompare(b.created) || a.id.localeCompare(b.id))
  for (const c of cards) place(nodeId.card(c.id), cardLane(c, lanes), CARD_SIZE.height)
  return out
}

export function nodePositions(chapter: ChapterSnapshot, canvas: Canvas, lanes: readonly Lane[]): Map<string, Point> {
  const grid = laneGrid(chapter, canvas, lanes)
  const out = new Map<string, Point>()
  for (const [id, p] of grid) out.set(id, canvas.board.layout[id] ?? p)
  let free = 0
  for (const s of canvas.board.stickies) {
    const id = nodeId.sticky(s.id)
    const saved = canvas.board.layout[id]
    if (saved) {
      out.set(id, saved)
      continue
    }
    out.set(id, { x: lanes.length * LANE_WIDTH + STICKY_MARGIN, y: free * (NOTE_SIZE.height + STICKY_GAP) })
    free++
  }
  return out
}
