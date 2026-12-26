import { useChapter } from '@/experiment-map/chapter/client'
import { createContext, useContext, useMemo, useState, type ReactNode } from 'react'

import { useCanvas } from '@/experiment-map/canvas/client'
import { nodeId, type Card, type CardStatus } from '@/experiment-map/canvas/types.ts'
import { type Experiment, type Missing } from '@/experiment-map/domain/experiments.ts'

export type View = 'timeline' | 'board'
export type Density = 'compact' | 'detailed'

export interface Filters {
  statuses: CardStatus[]
  datasets: string[]
  models: string[]
  people: string[]
  missing: Missing[]
  query: string
}

export const NO_FILTERS: Filters = { statuses: [], datasets: [], models: [], people: [], missing: [], query: '' }

export function matches(x: Experiment, f: Filters): boolean {
  if (f.statuses.length && !f.statuses.includes(x.status)) return false
  if (f.datasets.length && !f.datasets.some((d) => x.datasets.includes(d))) return false
  if (f.models.length && !f.models.some((m) => x.models.includes(m))) return false
  if (f.people.length && !f.people.some((p) => x.people.includes(p))) return false
  if (f.missing.length && !f.missing.every((m) => x.missing.includes(m))) return false
  const q = f.query.trim().toLowerCase()
  if (q) {
    const hay = [x.title, x.question, x.setup, x.result, x.verdict, x.rerun, ...x.gaps, ...x.datasets, ...x.models, ...x.people]
      .join(' ')
      .toLowerCase()
    if (!q.split(/\s+/).every((w) => hay.includes(w))) return false
  }
  return true
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export function hasWord(text: string, word: string): boolean {
  return new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(word)}(?![A-Za-z0-9])`, 'i').test(text)
}

export function matchesCard(c: Card, f: Filters): boolean {
  if (f.people.length || f.missing.length) return false
  if (f.statuses.length && !f.statuses.includes(c.status)) return false
  if (f.datasets.length && !f.datasets.some((d) => hasWord(c.dataset, d))) return false
  if (f.models.length && !f.models.some((m) => hasWord(c.model, m))) return false
  const q = f.query.trim().toLowerCase()
  if (q) {
    const details = c.kind === 'recorded' ? [c.summary, c.evidence.repo, c.evidence.results_path] : [c.spec?.step, c.spec?.arm, c.spec?.feature]
    const hay = [c.title, c.question, c.dataset, c.model, ...details].join(' ').toLowerCase()
    if (!q.split(/\s+/).every((w) => hay.includes(w))) return false
  }
  return true
}

export function isFiltered(f: Filters): boolean {
  return Boolean(f.statuses.length || f.datasets.length || f.models.length || f.people.length || f.missing.length || f.query.trim())
}

type Selection = { kind: 'experiment' | 'card'; id: string } | null

interface AppState {
  view: View
  setView: (v: View) => void
  filters: Filters
  setFilters: (patch: Partial<Filters>) => void
  clearFilters: () => void
  visible: Experiment[]
  visibleCards: Card[]
  visibleIds: Set<string>
  total: number
  selected: Experiment | null
  selectedCard: Card | null
  select: (id: string | null) => void
  selectCard: (id: string | null) => void
  showGaps: boolean
  setShowGaps: (on: boolean) => void
  density: Density
  setDensity: (d: Density) => void
  boardFocusId: string | null
  showOnBoard: (id: string) => void
  showCardOnBoard: (id: string) => void
  clearBoardFocus: () => void
}

const Ctx = createContext<AppState | null>(null)

export function AppStateProvider({ children }: { children: ReactNode }) {
  const { experiments } = useChapter()
  const { snapshot } = useCanvas()
  const [view, setView] = useState<View>('timeline')
  const [filters, setAll] = useState<Filters>(NO_FILTERS)
  const [selection, setSelection] = useState<Selection>(null)
  const [showGaps, setShowGaps] = useState(false)
  const [density, setDensity] = useState<Density>('compact')
  const [boardFocusId, setBoardFocusId] = useState<string | null>(null)
  const { cards } = snapshot

  const value = useMemo<AppState>(() => {
    const visible = experiments.filter((x) => matches(x, filters))
    const visibleCards = cards.filter((c) => matchesCard(c, filters))
    const focus = (node: string) => {
      setSelection(null)
      setBoardFocusId(node)
      setView('board')
    }
    return {
      view,
      setView,
      filters,
      setFilters: (patch) => setAll((f) => ({ ...f, ...patch })),
      clearFilters: () => setAll(NO_FILTERS),
      visible,
      visibleCards,
      visibleIds: new Set([...visible.map((x) => nodeId.experiment(x.id)), ...visibleCards.map((c) => nodeId.card(c.id))]),
      total: experiments.length + cards.length,
      selected: selection?.kind === 'experiment' ? (experiments.find((x) => x.id === selection.id) ?? null) : null,
      selectedCard: selection?.kind === 'card' ? (cards.find((c) => c.id === selection.id) ?? null) : null,
      select: (id) => setSelection(id === null ? null : { kind: 'experiment', id }),
      selectCard: (id) => setSelection(id === null ? null : { kind: 'card', id }),
      showGaps,
      setShowGaps,
      density,
      setDensity,
      boardFocusId,
      showOnBoard: (id) => focus(nodeId.experiment(id)),
      showCardOnBoard: (id) => focus(nodeId.card(id)),
      clearBoardFocus: () => setBoardFocusId(null),
    }
  }, [view, filters, selection, showGaps, density, boardFocusId, cards, experiments])

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useApp(): AppState {
  const v = useContext(Ctx)
  if (!v) throw new Error('useApp must be used inside AppStateProvider')
  return v
}
