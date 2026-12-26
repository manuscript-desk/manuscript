// @vitest-environment jsdom
import '@/test/dom'

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AppStateProvider, useApp } from '../app-state'
import { ChapterProvider } from '../chapter/client'
import { chapterLanes } from '../chapter/lanes.ts'
import { parseChapter } from '../chapter/parse.ts'
import { CanvasProvider } from '../canvas/client'
import { snap } from '../canvas/test-helpers.ts'
import { ExperimentSheet } from '../components/experiment-sheet'


const chapter = chapterLanes(parseChapter(String.raw`\section{Experiment Map}
\subsection{January 2027: Audit}
\begin{itemize}
\item \textbf{Validation audit}
\end{itemize}`))
const experiment = chapter.experiments[0]

function OpenExperiment() {
  const { select } = useApp()
  return <>
    <button type="button" onClick={() => select(experiment.id)}>Open experiment</button>
    <ExperimentSheet />
  </>
}

afterEach(() => {
  vi.unstubAllGlobals()
})

async function openWithFigures(figures: typeof experiment.figures) {
  vi.stubGlobal('EventSource', class { addEventListener() {} close() {} })
  vi.stubGlobal('fetch', vi.fn(async (url) => Response.json(url === '/api/canvas/chapter'
    ? { ...chapter, experiments: [{ ...experiment, figures }], rev: 'chapter' } : snap())))
  render(<ChapterProvider><CanvasProvider><AppStateProvider><OpenExperiment /></AppStateProvider></CanvasProvider></ChapterProvider>)

  fireEvent.click(await screen.findByRole('button', { name: 'Open experiment' }))
  return within(await screen.findByRole('dialog'))
}

it('links to the originals and retains the accessible PDF link when its image fails', async () => {
  const sheet = await openWithFigures([
    { src: 'audit results/first page.PDF', caption: 'PDF result' },
    { src: 'audit results/spike plot.png', caption: 'PNG result' },
  ])
  const pdf = sheet.getByRole('img', { name: 'PDF result' })
  const pdfLink = sheet.getByRole('link', { name: 'PDF result' })
  expect(pdfLink.getAttribute('href')).toBe('/figures/audit%20results/first%20page.PDF')
  expect(pdfLink.getAttribute('aria-label')).toBe('PDF result')
  expect(pdf.getAttribute('src')).toBe('/api/figures/preview?path=audit%20results%2Ffirst%20page.PDF')
  expect(pdf.getAttribute('loading')).toBe('lazy')
  expect(pdf.getAttribute('decoding')).toBe('async')

  const png = sheet.getByRole('img', { name: 'PNG result' })
  const pngHref = '/figures/audit%20results/spike%20plot.png'
  expect(png.tagName).toBe('IMG')
  expect(png.getAttribute('src')).toBe(pngHref)
  expect(sheet.getByRole('link', { name: 'PNG result' }).getAttribute('href')).toBe(pngHref)

  fireEvent.error(pdf)
  expect(sheet.queryByRole('img', { name: 'PDF result' })).toBeNull()
  expect(within(pdfLink).getByText('PDF').classList.contains('bg-muted')).toBe(true)
  expect(sheet.getByRole('link', { name: 'PDF result' })).toBe(pdfLink)

  fireEvent.click(sheet.getByRole('button', { name: 'Close' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})
