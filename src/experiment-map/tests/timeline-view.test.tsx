// @vitest-environment jsdom
import '@/test/dom'

import { render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AppStateProvider } from '../app-state'
import { CanvasProvider } from '../canvas/client'
import { laneOrFallback } from '../canvas/lanes.ts'
import { card, snap } from '../canvas/test-helpers.ts'
import { ChapterProvider } from '../chapter/client'
import { chapterLanes } from '../chapter/lanes.ts'
import { parseChapter } from '../chapter/parse.ts'
import { TimelineView } from '../views/timeline/timeline-view'

afterEach(() => vi.unstubAllGlobals())

const chapter = chapterLanes(parseChapter(String.raw`\section{Experiment Map}
\subsection{January 2027: Audit}
\begin{itemize}
\item \textbf{Validation audit}
\end{itemize}`))

it('renders a card whose lane id is unknown instead of crashing', async () => {
  vi.stubGlobal('EventSource', class { addEventListener() {} close() {} })
  vi.stubGlobal('fetch', vi.fn(async (url) => Response.json(url === '/api/canvas/chapter'
    ? { ...chapter, rev: 'chapter' } : snap({ cards: [card({ id: 'lost', title: 'Lost card', lane: 'no-such-lane' })] }))))
  render(<ChapterProvider><CanvasProvider><AppStateProvider><TimelineView /></AppStateProvider></CanvasProvider></ChapterProvider>)
  expect(await screen.findByRole('button', { name: /Lost card/ })).toBeTruthy()
})

it('falls back to a plain lane when the id is not in the list', () => {
  expect(laneOrFallback([{ id: 'a', label: 'A', summary: 's' }], 'gone')).toEqual({ id: 'gone', label: 'gone', summary: '' })
  expect(laneOrFallback([{ id: 'a', label: 'A', summary: 's' }], 'a').label).toBe('A')
})
