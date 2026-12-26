import type { LaneId } from '../chapter/lanes.ts'
import type { ParsedExperiment } from '../chapter/types.ts'

export const STATUSES = ['pass', 'fail', 'killed', 'void', 'not-run', 'open'] as const
export type Status = (typeof STATUSES)[number]

export const STATUS: Record<Status, { label: string; meaning: string }> = {
  pass: { label: 'Pass', meaning: 'Met its own pass rule.' },
  fail: { label: 'Fail', meaning: 'Ran to a result and did not meet its rule.' },
  killed: { label: 'Killed', meaning: 'Stopped at a gate before a full result.' },
  void: { label: 'Void', meaning: 'Result invalid or not safe to cite.' },
  'not-run': { label: 'Not run', meaning: 'Proposed or blocked, no result.' },
  open: { label: 'Open', meaning: 'Audit, diagnosis or inconclusive, no pass or fail.' },
}

export interface Figure {
  src: string
  caption: string
}

export interface EraNote {
  kind: string
  text: string
  line: number
}

export interface Era {
  id: string
  title: string
  span: string
  start: string
  end: string
  notes: EraNote[]
}

export const MISSING = {
  owner: 'Who ran it',
  dataset: 'Dataset',
  model: 'Model family',
  date: 'Exact date',
  figure: 'Figure or diagram',
} as const
export type Missing = keyof typeof MISSING

export interface Experiment extends ParsedExperiment {
  month: string
  lane: string
  missing: Missing[]
}

export { LANES, LANE_INDEX, OTHER_LANE, type LaneId } from '../chapter/lanes.ts'

export interface Handoff {
  from: LaneId
  to: LaneId
  label: string
  quote: string
}

export const HANDOFFS: Handoff[] = []

export function eraOf(x: Experiment, eras: readonly Era[]): Era | undefined {
  return eras.find((e) => e.id === x.era)
}

export function countBy<K extends string>(xs: Experiment[], key: (x: Experiment) => K): Record<K, number> {
  const out = {} as Record<K, number>
  for (const x of xs) out[key(x)] = (out[key(x)] ?? 0) + 1
  return out
}
