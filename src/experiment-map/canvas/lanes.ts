import type { ChapterSnapshot } from '../chapter/types.ts'
import { OTHER_LANE } from '../domain/experiments.ts'
import type { Canvas, Card, Lane } from './types.ts'

export function mergedLanes(chapter: ChapterSnapshot, canvas: Canvas): Lane[] {
  const known = new Set(chapter.lanes.map((l) => l.id))
  const extras = canvas.board.lanes.filter((l) => !known.has(l.id) && l.id !== OTHER_LANE.id)
  for (const lane of extras) known.add(lane.id)
  const usesOther = canvas.cards.some((c) => !known.has(c.lane)) || chapter.experiments.some((x) => x.lane === OTHER_LANE.id)
  return [...chapter.lanes, ...(usesOther ? [OTHER_LANE] : []), ...extras]
}

export function cardLane(card: Pick<Card, 'lane'>, lanes: readonly Lane[]): string {
  return lanes.some((l) => l.id === card.lane) ? card.lane : OTHER_LANE.id
}

export function laneOrFallback(lanes: readonly Lane[], id: string): Lane {
  return lanes.find((l) => l.id === id) ?? { id, label: id, summary: '' }
}
