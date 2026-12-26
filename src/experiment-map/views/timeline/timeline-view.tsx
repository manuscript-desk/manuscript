import { SearchX } from 'lucide-react'
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { useApp } from '@/experiment-map/app-state'
import { useCanvas } from '@/experiment-map/canvas/client'
import { cardMonth } from '@/experiment-map/canvas/card-timeline.ts'
import { cardLane, laneOrFallback } from '@/experiment-map/canvas/lanes.ts'
import { nodeId, type CardStatus } from '@/experiment-map/canvas/types.ts'
import { Button } from '@/components/ui/button'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { useChapter } from '@/experiment-map/chapter/client'
import { layoutTimeline, type TimelineItem } from '@/experiment-map/domain/timeline-layout.ts'

import { Axis, useAxisHeight } from './axis'
import { CardChip, Chip } from './chip'
import { LAYOUT_OPTIONS } from './config'
import { Handoffs, computeLinks } from './handoffs'
import { SegmentBox } from './segment'

const lastScroll = { left: 0, top: 0 }

export function TimelineView() {
  const { experiments } = useChapter()
  const { density, visibleIds, total, selected, selectedCard, select, selectCard, showGaps, clearFilters } = useApp()
  const { snapshot, lanes } = useCanvas()
  const { cards } = snapshot
  const [today] = useState(() => new Date())
  const thisMonth = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`
  const scroller = useRef<HTMLDivElement>(null)
  const options = LAYOUT_OPTIONS[density]
  const items = useMemo<TimelineItem[]>(
    () => [
      ...experiments.map((x) => ({ key: nodeId.experiment(x.id), lane: x.lane, month: x.month || null })),
      ...cards.map((c) => ({ key: nodeId.card(c.id), lane: cardLane(c, lanes), month: cardMonth(c) })),
    ],
    [experiments, cards, lanes],
  )
  const layout = useMemo(() => layoutTimeline(items, options, lanes, thisMonth), [items, options, lanes, thisMonth])
  const tallies = useMemo(() => {
    const out = new Map<string, Partial<Record<CardStatus, number>>>()
    const add = (lane: string, status: CardStatus) => {
      const t = out.get(lane) ?? {}
      t[status] = (t[status] ?? 0) + 1
      out.set(lane, t)
    }
    for (const x of experiments) add(x.lane, x.status)
    for (const c of cards) add(cardLane(c, lanes), c.status)
    return out
  }, [experiments, cards, lanes])
  const links = useMemo(() => computeLinks(layout, options.headerHeight ?? 28), [layout, options])
  const axisHeight = useAxisHeight(layout.columns)

  const todayX = useMemo(() => {
    const col = layout.columns.find((c) => c.kind === 'month' && c.month === thisMonth)
    if (!col) return null
    const days = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate()
    return col.x + (col.width * (today.getDate() - 1)) / days
  }, [layout, today, thisMonth])

  useLayoutEffect(() => {
    scroller.current?.scrollTo(lastScroll.left, lastScroll.top)
  }, [])

  const jump = useCallback((x: number) => {
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    scroller.current?.scrollTo({ left: Math.max(0, x - 8), behavior: reduced ? 'instant' : 'smooth' })
  }, [])

  return (
    <div className="absolute inset-0">
      <div
        ref={scroller}
        className="h-full overflow-auto"
        onScroll={(e) => {
          lastScroll.left = e.currentTarget.scrollLeft
          lastScroll.top = e.currentTarget.scrollTop
        }}
      >
        <div className="relative" style={{ width: layout.width, height: axisHeight + layout.height }}>
          <div className="sticky top-0 z-30" style={{ height: axisHeight }}>
            <Axis layout={layout} todayX={todayX} onJump={jump} />
          </div>
          <div className="relative" style={{ width: layout.width, height: layout.height }}>
              {layout.columns.map((c) =>
                c.kind === 'break' ? (
                  <div
                    key={`b${c.from}`}
                    className="absolute inset-y-0 border-x border-dashed bg-muted/60"
                    style={{ left: c.x, width: c.width }}
                  >
                    <p
                      className="tabular sticky mx-auto w-fit text-xs text-muted-foreground [writing-mode:vertical-rl]"
                      style={{ top: axisHeight + 12 }}
                    >
                      {c.months} months, no entries
                    </p>
                  </div>
                ) : c.kind === 'next' ? (
                  <div key="next" className="absolute inset-y-0 border-l border-dashed bg-muted/30" style={{ left: c.x, width: c.width }} />
                ) : (
                  <div key={c.month} className="absolute inset-y-0 border-l border-border/50" style={{ left: c.x, width: c.width }} />
                ),
              )}
              {todayX !== null && (
                <div className="pointer-events-none absolute inset-y-0 w-px bg-foreground/70" style={{ left: todayX }} />
              )}
              {layout.segments.map((segment) => (
                <SegmentBox
                  key={segment.id}
                  segment={segment}
                  lane={laneOrFallback(lanes, segment.id)}
                  tally={tallies.get(segment.id) ?? {}}
                  headerHeight={options.headerHeight ?? 28}
                />
              ))}
              {experiments.map((x) => {
                const key = nodeId.experiment(x.id)
                const at = layout.placements.get(key)
                if (!at) return null
                return (
                  <Chip
                    key={key}
                    x={x}
                    at={at}
                    size={{ width: options.itemWidth, height: options.itemHeight }}
                    density={density}
                    visible={visibleIds.has(key)}
                    selected={selected?.id === x.id}
                    showGaps={showGaps}
                    onSelect={select}
                  />
                )
              })}
              {cards.map((c) => {
                const key = nodeId.card(c.id)
                const at = layout.placements.get(key)
                if (!at) return null
                return (
                  <CardChip
                    key={key}
                    card={c}
                    at={at}
                    size={{ width: options.itemWidth, height: options.itemHeight }}
                    density={density}
                    visible={visibleIds.has(key)}
                    selected={selectedCard?.id === c.id}
                    onSelect={selectCard}
                  />
                )
              })}
              <Handoffs links={links} width={layout.width} height={layout.height} />
          </div>
        </div>
      </div>
      {visibleIds.size === 0 && (
        <div className="pointer-events-none absolute inset-0 z-40 flex items-center justify-center p-6">
          <Empty className="pointer-events-auto max-w-sm flex-none border bg-popover shadow-md">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <SearchX />
              </EmptyMedia>
              <EmptyTitle>No experiments match these filters</EmptyTitle>
              <EmptyDescription>Clear the filters to see all {total} experiments.</EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button variant="outline" onClick={clearFilters}>
                Clear filters
              </Button>
            </EmptyContent>
          </Empty>
        </div>
      )}
    </div>
  )
}
