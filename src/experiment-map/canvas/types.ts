export const CANVAS_VERSION = 1
export const MIN_CELL = 5
export const ID_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/

export const TINTS = ['yellow', 'blue', 'green', 'pink', 'grey'] as const
export type Tint = (typeof TINTS)[number]

export const CARD_STATUSES = ['idea', 'proposed', 'approved', 'running', 'open', 'pass', 'fail', 'killed', 'void', 'not-run'] as const
export type CardStatus = (typeof CARD_STATUSES)[number]

export const VERDICTS = ['open', 'pass', 'fail', 'killed', 'void', 'not-run'] as const satisfies readonly CardStatus[]
export type Verdict = (typeof VERDICTS)[number]

export const RUN_OUTCOMES = ['running', 'succeeded', 'failed', 'killed', 'timeout'] as const
export type RunOutcome = (typeof RUN_OUTCOMES)[number]

export type Actor = 'browser' | 'agent'

export interface Lane {
  id: string
  label: string
  summary: string
}

export interface Point {
  x: number
  y: number
}

export interface Sticky {
  id: string
  text: string
  tint: Tint
}

export interface BoardEdge {
  id: string
  source: string
  target: string
  sourceHandle: string | null
  targetHandle: string | null
  label: string
}

export interface Board {
  version: typeof CANVAS_VERSION
  lanes: Lane[]
  hidden: string[]
  layout: Record<string, Point>
  stickies: Sticky[]
  edges: BoardEdge[]
}

export interface Spec {
  repo: string
  step: string
  args: string[]
  view: string
  feature: string
  arm: string
  seeds: number[]
  gpu: string
  timeout_s: number
  cost_estimate_usd: number
  kill_rule: string
  protocol_sha: string
}

export interface Approval {
  at: string
  by: 'author'
  via: 'board-button'
  spec_hash: string
}

export interface Run {
  sha: string
  app_id: string
  spec_hash: string
  started: string
  finished: string | null
  outcome: RunOutcome
  results_path: string
  metrics: Record<string, number>
  counts: Record<string, number>
}

export interface LogEntry {
  at: string
  by: 'agent' | 'author'
  text: string
}

interface CardBase {
  id: string
  title: string
  lane: string
  question: string
  dataset: string
  model: string
  log: LogEntry[]
  created: string
  updated: string
}

export interface PlannedCard extends CardBase {
  kind?: 'planned'
  status: CardStatus
  spec: Spec | null
  approval: Approval | null
  runs: Run[]
}

export const RECORDED_VERDICTS = ['open', 'pass', 'fail', 'killed', 'void'] as const
export type RecordedVerdict = typeof RECORDED_VERDICTS[number]

export interface ExternalEvidence {
  repo: string
  sha: string | null
  results_path: string
  metrics: Record<string, number>
  counts: Record<string, number>
}

export interface RecordedCard extends CardBase {
  kind: 'recorded'
  status: RecordedVerdict
  completedOn: string
  summary: string
  evidence: ExternalEvidence
}

export type Card = PlannedCard | RecordedCard
export const isRecordedCard = (card: Card): card is RecordedCard => card.kind === 'recorded'
export const isPlannedCard = (card: Card): card is PlannedCard => !isRecordedCard(card)
export type RecordExternalInput = Omit<RecordedCard, 'kind' | 'created' | 'updated' | 'log' | 'question' | 'model' | 'dataset'>
  & Partial<Pick<RecordedCard, 'question' | 'dataset' | 'model'>>

export interface Canvas {
  board: Board
  cards: Card[]
}

export interface CanvasSnapshot extends Canvas {
  rev: string
  seq: number
}

export type CardFields = Partial<Pick<Card, 'title' | 'lane' | 'question' | 'dataset' | 'model'>>

export type Op =
  | { op: 'move'; node: string; x: number; y: number }
  | { op: 'show-experiment'; experimentId: string }
  | { op: 'hide-experiment'; experimentId: string }
  | { op: 'add-sticky'; id: string; text: string; tint: Tint }
  | { op: 'edit-sticky'; id: string; text?: string; tint?: Tint }
  | { op: 'delete-sticky'; id: string }
  | { op: 'add-edge'; edge: BoardEdge }
  | { op: 'label-edge'; id: string; label: string }
  | { op: 'delete-edge'; id: string }
  | { op: 'add-lane'; lane: Lane }
  | { op: 'reset-board' }
  | { op: 'add-card'; card: { id: string; title: string; lane: string } & CardFields }
  | { op: 'record-external'; card: RecordExternalInput; after?: string[] }
  | { op: 'edit-card'; id: string; fields: CardFields }
  | { op: 'set-spec'; id: string; spec: Spec }
  | { op: 'approve'; id: string; spec_hash: string }
  | { op: 'revoke'; id: string }
  | { op: 'set-status'; id: string; status: Verdict }
  | { op: 'link-run'; id: string; run: Run }
  | { op: 'log'; id: string; text: string }

export interface OpContext {
  actor: Actor
  now: string
  experimentIds: ReadonlySet<string>
  chapterLaneIds: ReadonlySet<string>
}

export type OpResult = { ok: true; canvas: Canvas } | { ok: false; code: 'invalid' | 'conflict' | 'forbidden'; errors: string[] }

export const nodeId = {
  experiment: (id: string) => `exp:${id}`,
  card: (id: string) => `card:${id}`,
  sticky: (id: string) => `sticky:${id}`,
}
