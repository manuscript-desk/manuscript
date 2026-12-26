import type { PlannedCard, CanvasSnapshot, RecordExternalInput, RecordedCard } from './types.ts'

export function snap(partial: Partial<CanvasSnapshot> = {}): CanvasSnapshot {
  return {
    rev: 'r',
    seq: 1,
    board: { version: 1, lanes: [], hidden: [], layout: {}, stickies: [], edges: [] },
    cards: [],
    ...partial,
  }
}

export function card(partial: Partial<PlannedCard> & { id: string }): PlannedCard {
  return {
    title: partial.id,
    lane: 'bilayer-sweep',
    status: 'idea',
    question: '',
    dataset: '',
    model: '',
    spec: null,
    approval: null,
    runs: [],
    log: [],
    created: '2026-11-20T09:00:00.000Z',
    updated: '2026-11-20T09:00:00.000Z',
    ...partial,
  }
}

export const external: RecordExternalInput = {
  id: 'external-audit', title: 'External audit', lane: 'bilayer-sweep', status: 'pass',
  completedOn: '2024-02-29', summary: 'Aggregate validation results.',
  evidence: { repo: 'examples/audits', sha: 'abcdef1', results_path: 'results/audit.json', metrics: { recall: 0.75, auc: 0.88 }, counts: { rows: 15, folds: 5 } },
}

export const recorded = (): RecordedCard => ({
  ...external, kind: 'recorded', dataset: '', question: '', model: '', log: [],
  created: '2026-11-20T09:00:00Z', updated: '2026-11-21T09:00:00Z',
})
