import { useChapter } from '@/experiment-map/chapter/client'
import { Info } from 'lucide-react'
import { useMemo } from 'react'

import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { formatMonth } from '@/experiment-map/components/experiment-meta'
import { type Era } from '@/experiment-map/domain/experiments.ts'
import type { Column, TimelineLayout } from '@/experiment-map/domain/timeline-layout.ts'

import { ERA_ROW_HEIGHT, MONTH_ROW_HEIGHT } from './config'

const SHORT = new Intl.DateTimeFormat('en-GB', { month: 'short' })

function columnAt(columns: Column[], month: string): Column | undefined {
  return columns.find((c) => (c.kind === 'month' ? c.month === month : c.kind === 'break' && c.from <= month && month <= c.to))
}

interface Bracket {
  era: Era
  x: number
  width: number
  row: number
}

function useBrackets(columns: Column[]): { brackets: Bracket[]; rows: number } {
  const { eras } = useChapter()
  return useMemo(() => {
    const rowEnds: number[] = []
    const brackets: Bracket[] = []
    for (const era of eras) {
      const a = columnAt(columns, era.start)
      const b = columnAt(columns, era.end)
      if (!a || !b) continue
      const x = a.x
      const end = b.x + b.width
      let row = rowEnds.findIndex((e) => e <= x)
      if (row === -1) row = rowEnds.length
      rowEnds[row] = end
      brackets.push({ era, x, width: end - x, row })
    }
    return { brackets, rows: Math.max(1, rowEnds.length) }
  }, [columns, eras])
}

export function useAxisHeight(columns: Column[]): number {
  return useBrackets(columns).rows * ERA_ROW_HEIGHT + MONTH_ROW_HEIGHT
}

function EraNotes({ era }: { era: Era }) {
  return (
    <HoverCard>
      <HoverCardTrigger
        delay={150}
        aria-label={`Notes on ${era.title}`}
        render={
          <button
            type="button"
            className="mr-1 grid size-5 shrink-0 place-items-center rounded-sm text-muted-foreground outline-none hover:bg-background hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
          />
        }
      >
        <Info className="size-3.5" />
      </HoverCardTrigger>
      <HoverCardContent side="bottom" align="start" className="flex max-h-80 w-80 flex-col gap-2 overflow-auto">
        {era.notes.map((n) => (
          <p key={n.line} className="text-xs">
            <span className="font-medium">{n.kind}</span>
            <span className="text-muted-foreground"> · </span>
            {n.text}
          </p>
        ))}
      </HoverCardContent>
    </HoverCard>
  )
}

interface AxisProps {
  layout: TimelineLayout
  todayX: number | null
  onJump: (x: number) => void
}

export function Axis({ layout, todayX, onJump }: AxisProps) {
  const { columns, width } = layout
  const { brackets, rows } = useBrackets(columns)
  const firstMonth = columns.find((c) => c.kind === 'month')
  const monthTop = rows * ERA_ROW_HEIGHT

  return (
    <div className="relative border-b bg-background" style={{ width, height: monthTop + MONTH_ROW_HEIGHT }}>
      {brackets.map(({ era, x, width: w, row }) => (
        <div
          key={era.id}
          className="absolute overflow-clip rounded-md border bg-muted/60"
          style={{ left: x + 2, width: w - 4, top: row * ERA_ROW_HEIGHT + 3, height: ERA_ROW_HEIGHT - 6 }}
        >
          <div className="sticky left-0 flex h-full w-fit max-w-full items-center">
            <button
              type="button"
              title={`${era.title} (${era.span})`}
              onClick={() => onJump(x)}
              className="flex h-full min-w-0 items-baseline gap-1.5 px-2 text-left text-xs outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring/50"
            >
              <span className="truncate font-medium">{era.title}</span>
              <span className="shrink-0 text-muted-foreground">{era.span}</span>
            </button>
            {era.notes.length > 0 && <EraNotes era={era} />}
          </div>
        </div>
      ))}
      {columns.map((c, i) => {
        const style = { left: c.x, width: c.width, top: monthTop, height: MONTH_ROW_HEIGHT }
        if (c.kind === 'break') {
          return (
            <div
              key={`b${c.from}`}
              className="absolute flex items-center justify-center border-x border-dashed bg-muted px-1 text-center text-xs text-muted-foreground"
              style={style}
            >
              {formatMonth(c.from)} – {formatMonth(c.to)}
            </div>
          )
        }
        if (c.kind === 'next') {
          return (
            <div
              key="next"
              className="absolute border-l border-dashed px-1.5 pt-1 text-xs/4 font-medium text-foreground"
              style={style}
            >
              Next
            </div>
          )
        }
        const date = new Date(`${c.month}-01T00:00:00`)
        const showYear = c === firstMonth || c.month.endsWith('-01') || columns[i - 1]?.kind === 'break'
        return (
          <div
            key={c.month}
            className="absolute border-l border-border/60 px-1.5 pt-1 text-xs/4 text-muted-foreground"
            style={style}
          >
            <span className="tabular whitespace-nowrap">
              {Number.isNaN(date.getTime()) ? c.month : SHORT.format(date)}
              {showYear && !Number.isNaN(date.getTime()) && <span className="font-medium text-foreground"> {c.month.slice(0, 4)}</span>}
            </span>
          </div>
        )
      })}
      {todayX !== null && (
        <span
          className="absolute z-10 rounded-sm bg-foreground px-1 text-xs/4 font-medium text-background"
          style={{ left: todayX, bottom: 2 }}
        >
          Today
        </span>
      )}
    </div>
  )
}
