// @vitest-environment jsdom
import '@/test/dom'

import { act, render } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ChapterProvider } from '../chapter/client'
import { chapterLanes } from '../chapter/lanes.ts'
import { parseChapter } from '../chapter/parse.ts'
import { AppStateProvider } from '@/experiment-map/app-state'
import { CanvasProvider } from '@/experiment-map/canvas/client'
import { FilterRow, HeaderControls } from '@/experiment-map/components/filter-bar'
import { SdkButton, ViewTab, ViewTabList, ViewTabs } from '@/experiment-map/components/sdk-controls'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ThemeToggle } from '@/components/theme-toggle'
import { ALLOWED_CONTROLS } from '@/lib/ui-drive/policy'

import { getMapAgent } from './page-bridge.ts'

vi.mock('next-themes', () => ({ useTheme: () => ({ theme: 'light', resolvedTheme: 'light', setTheme: vi.fn() }) }))

const EMPTY = { rev: 'r0', seq: 0, board: { version: 1, lanes: [], hidden: [], layout: {}, stickies: [], edges: [] }, cards: [] }

class FakeEventSource {
  addEventListener() {}
  close() {}
}

beforeEach(() => {
  vi.stubGlobal('EventSource', FakeEventSource)
  vi.stubGlobal('fetch', vi.fn(async (url) => Response.json(url === '/api/canvas/chapter' ? { ...chapterLanes(parseChapter('')), rev: 'test' } : EMPTY)))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function Providers({ children }: { children: ReactNode }) {
  return (
    <ChapterProvider>
      <CanvasProvider>
        <AppStateProvider>
          <TooltipProvider>{children}</TooltipProvider>
        </AppStateProvider>
      </CanvasProvider>
    </ChapterProvider>
  )
}

describe('the map bridge', () => {
  it('refuses a press on a part inside data-agent-confirm', async () => {
    let pressed = 0
    render(
      <div data-agent-confirm="Approves a compute run. Only the author may approve it.">
        <SdkButton onClick={() => pressed++}>Approve</SdkButton>
      </div>,
    )
    const agent = getMapAgent()!

    let result!: Awaited<ReturnType<typeof agent.act>>
    await act(async () => {
      result = await agent.act({ steps: [{ ref: 'Approve', action: 'press' }] })
    })

    expect(result.ok).toBe(false)
    expect(result.error?.message).toMatch(/^Needs a person/)
    expect(pressed).toBe(0)
  })

  it('presses a part that has no confirm mark', async () => {
    let pressed = 0
    render(<SdkButton onClick={() => pressed++}>Refresh</SdkButton>)

    await act(async () => {
      await getMapAgent()!.act({ steps: [{ ref: 'Refresh', action: 'press' }] })
    })

    expect(pressed).toBe(1)
  })

  it('lists no control whose label is also a desk or layout label', async () => {
    render(
      <Providers>
        <ViewTabs value="timeline">
          <ViewTabList aria-label="View">
            <ViewTab value="timeline">Timeline</ViewTab>
            <ViewTab value="board">Board</ViewTab>
          </ViewTabList>
        </ViewTabs>
        <HeaderControls />
        <FilterRow />
        <ThemeToggle />
      </Providers>,
    )
    await act(async () => {})

    const labels = getMapAgent()!.snapshot().map((component) => component.label)
    expect(labels).toEqual(expect.arrayContaining(['View', 'Search', 'Density', 'Show gaps', 'Status', 'Dataset', 'Model']))
    const taken = new Set([...ALLOWED_CONTROLS.map((control) => control.label), 'Dark theme'])
    expect(labels.filter((label) => taken.has(label ?? ''))).toEqual([])
  })
})
