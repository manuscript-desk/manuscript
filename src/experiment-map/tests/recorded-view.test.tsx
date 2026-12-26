// @vitest-environment jsdom
import '@/test/dom'

import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AppStateProvider, matchesCard, NO_FILTERS, useApp } from '../app-state'
import { ChapterProvider } from '../chapter/client'
import { chapterLanes } from '../chapter/lanes.ts'
import { parseChapter } from '../chapter/parse.ts'
import { CanvasProvider, useCanvas } from '../canvas/client'
import { recorded, snap } from '../canvas/test-helpers.ts'
import { CardSheet } from '../components/card-sheet'
import { CardChip } from '../views/timeline/chip'

const card = { ...recorded(), log: [{ at: '2026-11-20', by: 'agent' as const, text: 'Reviewed the audit.' }] }

function MapCard() {
  const { snapshot } = useCanvas()
  const { selectCard } = useApp()
  if (!snapshot.cards[0]) return null
  return <>
    <CardChip card={snapshot.cards[0]} at={{ x: 0, y: 0 }} size={{ width: 200, height: 44 }}
      density="compact" visible selected={false} onSelect={selectCard} />
    <CardSheet />
  </>
}

afterEach(() => vi.unstubAllGlobals())

it('opens the external evidence sheet from a labelled timeline card without any run controls', async () => {
  vi.stubGlobal('EventSource', class { addEventListener() {} close() {} })
  vi.stubGlobal('fetch', vi.fn(async (url) => Response.json(url === '/api/canvas/chapter'
    ? { ...chapterLanes(parseChapter('')), rev: 'chapter' } : snap({ cards: [card] }))))
  render(<ChapterProvider><CanvasProvider><AppStateProvider><MapCard /></AppStateProvider></CanvasProvider></ChapterProvider>)
  const button = await screen.findByRole('button', { name: /Recorded externally/ })
  expect(button.textContent).toContain(card.completedOn)
  fireEvent.click(button)
  const sheet = within(await screen.findByRole('dialog'))
  expect(sheet.getByText('Recorded from an external run. Not launched through Manuscript approval.')).toBeTruthy()
  for (const text of [card.completedOn, card.summary, card.evidence.repo, card.evidence.sha!, card.evidence.results_path, 'auc 0.88', 'folds 5', card.log[0].text])
    expect(sheet.getByText(text)).toBeTruthy()
  for (const title of ['Spec', 'Approval', 'Runs']) expect(sheet.queryByRole('heading', { name: title })).toBeNull()
  expect(sheet.queryByRole('button', { name: /approve|revoke/i })).toBeNull()
})

it('finds a recorded card by summary, repository or results path', () => {
  for (const query of ['aggregate validation', 'examples/audits', 'audit.json'])
    expect(matchesCard(card, { ...NO_FILTERS, query })).toBe(true)
  expect(matchesCard(card, { ...NO_FILTERS, query: 'not in evidence' })).toBe(false)
})
