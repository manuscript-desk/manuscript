// @vitest-environment jsdom
import '@/test/dom'

import type { ReactNode } from 'react'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { snap } from '../canvas/test-helpers.ts'
import { BoardView } from '../views/board/board-view'

const apply = vi.fn()
const selectCard = vi.fn()
const clearBoardFocus = vi.fn()

vi.mock('@xyflow/react', () => ({
  Background: () => <div data-testid="rf-background" />,
  BackgroundVariant: { Dots: 'dots' },
  ConnectionMode: { Loose: 'loose' },
  MarkerType: { ArrowClosed: 'arrowclosed' },
  MiniMap: ({ className }: { className?: string }) => <div data-testid="rf-minimap" className={className} />,
  Panel: ({ children, position, className }: { children: ReactNode; position?: string; className?: string }) => (
    <div data-testid="rf-panel" data-position={position} className={className}>
      {children}
    </div>
  ),
  ReactFlow: ({ children, className }: { children: ReactNode; className?: string }) => (
    <div data-testid="rf-flow" className={className}>
      {children}
    </div>
  ),
  ReactFlowProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
  useEdgesState: (initial: unknown[]) => [initial, vi.fn(), vi.fn()],
  useNodesState: (initial: unknown[]) => [initial, vi.fn(), vi.fn()],
  useReactFlow: () => ({
    screenToFlowPosition: (p: { x: number; y: number }) => p,
    setViewport: vi.fn(),
    fitView: vi.fn(),
    getEdges: () => [],
    getZoom: () => 1,
    setCenter: vi.fn(),
  }),
}))

vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }))
vi.mock('@/experiment-map/components/zoom-slider', () => ({ ZoomSlider: () => <div data-testid="zoom-slider" /> }))
vi.mock('@/experiment-map/app-state', () => ({
  useApp: () => ({ boardFocusId: null, clearBoardFocus, selectCard }),
}))
vi.mock('@/experiment-map/chapter/client', () => ({
  useChapter: () => ({ experiments: [], lanes: [{ id: 'bilayer-sweep', label: 'Bilayer Sweep', summary: '' }], source: 'chapter.tex' }),
}))
vi.mock('@/experiment-map/canvas/client', () => ({
  useCanvas: () => ({
    snapshot: snap(),
    lanes: [{ id: 'bilayer-sweep', label: 'Bilayer Sweep', summary: '' }],
    apply,
  }),
}))

let resizeCallback: ResizeObserverCallback | null = null

class FakeResizeObserver {
  constructor(cb: ResizeObserverCallback) {
    resizeCallback = cb
  }
  observe() {}
  disconnect() {}
  unobserve() {}
}

beforeEach(() => {
  apply.mockReset()
  resizeCallback = null
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('BoardView layout and minimap', () => {
  it('places the board toolbar in a flex header above ReactFlow instead of a floating Panel', () => {
    const { container } = render(<BoardView />)
    const toolbar = screen.getByRole('group', { name: 'Board actions' })
    const canvas = container.querySelector('[data-slot="board-canvas"]') as HTMLElement
    const flow = screen.getByTestId('rf-flow')

    expect(toolbar.parentElement).toBe(canvas.parentElement)
    expect(toolbar.parentElement?.className).toContain('flex-col')
    expect(toolbar.className).toContain('shrink-0')
    expect(canvas.className).toContain('flex-1')
    expect(flow.contains(toolbar)).toBe(false)
    expect(screen.queryByTestId('rf-panel')).toBeNull()

    expect(within(toolbar).getByRole('button', { name: 'Add note' })).toBeTruthy()
    expect(within(toolbar).getByRole('button', { name: 'Tidy by lane' })).toBeTruthy()
    expect(within(toolbar).getByRole('button', { name: 'Export' })).toBeTruthy()
    expect(within(toolbar).getByRole('button', { name: 'Clear board' })).toBeTruthy()
    expect(within(toolbar).getByRole('button', { name: 'More board actions' })).toBeTruthy()
  })

  it('hides the minimap on narrow containers and lets the user toggle it explicitly', () => {
    render(<BoardView />)

    const initialMinimap = screen.getByTestId('rf-minimap')
    expect(initialMinimap.className).toContain('@max-lg:hidden')

    const toggle = screen.getByRole('button', { name: 'Hide minimap' })
    expect(toggle.getAttribute('aria-pressed')).toBe('true')

    fireEvent.click(toggle)
    expect(screen.queryByTestId('rf-minimap')).toBeNull()
    expect(screen.getByRole('button', { name: 'Show minimap' }).getAttribute('aria-pressed')).toBe('false')

    fireEvent.click(screen.getByRole('button', { name: 'Show minimap' }))
    expect(screen.getByTestId('rf-minimap').className).not.toContain('@max-lg:hidden')
  })

  it('defaults the minimap to hidden when the board container narrows to phone width', () => {
    render(<BoardView />)
    expect(screen.getByTestId('rf-minimap')).toBeTruthy()

    act(() => {
      resizeCallback?.(
        [{ contentRect: { width: 390 } } as ResizeObserverEntry],
        {} as ResizeObserver,
      )
    })

    expect(screen.queryByTestId('rf-minimap')).toBeNull()
    const showButton = screen.getByRole('button', { name: 'Show minimap' })
    expect(showButton.getAttribute('aria-pressed')).toBe('false')

    fireEvent.click(showButton)
    expect(screen.getByTestId('rf-minimap')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Hide minimap' }).getAttribute('aria-pressed')).toBe('true')
  })

  it('opens the Clear the board confirmation dialog from the toolbar button', async () => {
    render(<BoardView />)
    fireEvent.click(screen.getByRole('button', { name: 'Clear board' }))
    const dialog = await screen.findByRole('dialog', { name: 'Clear the board?' })
    expect(within(dialog).getByRole('button', { name: 'Clear board' })).toBeTruthy()
  })
})
