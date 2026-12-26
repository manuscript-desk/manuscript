import { isRecordedCard, type Card } from './types.ts'

const NEXT_STATUSES = new Set(['idea', 'proposed', 'approved'])

const monthOf = (iso: string) => iso.slice(0, 7)

export function cardMonth(card: Card): string | null {
  if (isRecordedCard(card)) return monthOf(card.completedOn)
  if (NEXT_STATUSES.has(card.status)) return null
  if (card.status === 'running') {
    const starts = card.runs.map((r) => r.started).sort()
    return monthOf(starts.length ? starts[starts.length - 1] : card.updated)
  }
  const finishes = card.runs.flatMap((r) => (r.finished ? [r.finished] : [])).sort()
  return monthOf(finishes.length ? finishes[finishes.length - 1] : card.updated)
}
