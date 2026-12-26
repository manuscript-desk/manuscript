import { useMemo } from 'react'

import { AppStateProvider, useApp, type View } from '@/experiment-map/app-state'
import { parseNodeRef } from '@/experiment-map/canvas/node-ref.ts'
import { CanvasProvider, useCanvas } from '@/experiment-map/canvas/client'
import { nodeId } from '@/experiment-map/canvas/types.ts'
import { useRetireApprovalToasts } from '@/experiment-map/components/approve-run'
import { CanvasRegion } from '@/experiment-map/components/canvas-region'
import { CanvasGate } from '@/experiment-map/components/canvas-gate'
import { CanvasNotice } from '@/experiment-map/components/canvas-notice'
import { CardSheet } from '@/experiment-map/components/card-sheet'
import { ExperimentSheet } from '@/experiment-map/components/experiment-sheet'
import { FilterRow, HeaderControls } from '@/experiment-map/components/filter-bar'
import { ViewTab, ViewTabList, ViewTabs } from '@/experiment-map/components/sdk-controls'
import { ChapterProvider, useChapter } from '@/experiment-map/chapter/client'
import { BoardView } from '@/experiment-map/views/board/board-view'
import { TimelineView } from '@/experiment-map/views/timeline/timeline-view'

function Shell() {
  const { experiments, source } = useChapter()
  const { view, setView, selected, selectedCard, select, selectCard, showOnBoard, showCardOnBoard } = useApp()
  const { snapshot } = useCanvas()
  useRetireApprovalToasts(snapshot.cards)
  const items = useMemo(
    () => [
      ...experiments.map((x) => ({ value: nodeId.experiment(x.id), label: x.title })),
      ...snapshot.cards.map((c) => ({ value: nodeId.card(c.id), label: c.title })),
    ],
    [experiments, snapshot.cards],
  )
  const open = selected ? nodeId.experiment(selected.id) : selectedCard ? nodeId.card(selectedCard.id) : ''
  const onValueChange = (value: string) => {
    const node = parseNodeRef(value)
    if (node?.kind === 'experiment') select(node.id)
    else if (node?.kind === 'card') selectCard(node.id)
    else select(null)
  }
  const onShowOnBoard = (value: string) => {
    const node = parseNodeRef(value)
    if (node?.kind === 'experiment') showOnBoard(node.id)
    else if (node?.kind === 'card') showCardOnBoard(node.id)
  }
  return (
    <div className="@container relative flex min-h-0 flex-1 flex-col bg-background">
      <header className="flex min-h-14 shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b px-4 py-2 @[90rem]:flex-nowrap @[90rem]:gap-6 @[90rem]:py-0">
        <div className="flex min-w-0 flex-col leading-tight">
          <h1 className="text-sm font-semibold whitespace-nowrap">Experiment Map</h1>
          <p className="hidden truncate text-xs @3xl:block text-muted-foreground">
            <span className="tabular">{experiments.length}</span> experiments from <code className="font-mono">{source}</code>
            {snapshot.cards.length > 0 && <> and <span className="tabular">{snapshot.cards.length}</span> {snapshot.cards.length === 1 ? 'card' : 'cards'}</>}
          </p>
        </div>
        <ViewTabs value={view} onValueChange={(v) => v && setView(v as View)}>
          <ViewTabList aria-label="View">
            <ViewTab value="timeline">Timeline</ViewTab>
            <ViewTab value="board">Board</ViewTab>
          </ViewTabList>
        </ViewTabs>
        <HeaderControls />
      </header>
      <FilterRow />
      <CanvasRegion aria-label="Canvas" className="relative min-h-0 flex-1" value={open} items={items} onValueChange={onValueChange} onShowOnBoard={onShowOnBoard}>
        <CanvasGate>{view === 'timeline' ? <TimelineView /> : <BoardView />}</CanvasGate>
      </CanvasRegion>
      <ExperimentSheet />
      <CardSheet />
      <CanvasNotice />
    </div>
  )
}

export default function App() {
  return (
    <ChapterProvider>
      <CanvasProvider>
        <AppStateProvider>
          <Shell />
        </AppStateProvider>
      </CanvasProvider>
    </ChapterProvider>
  )
}
