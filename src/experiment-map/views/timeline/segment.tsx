import { Info } from 'lucide-react'

import { StatusIcon } from '@/experiment-map/components/experiment-meta'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { CARD_STATUSES, type CardStatus, type Lane } from '@/experiment-map/canvas/types.ts'
import type { Segment } from '@/experiment-map/domain/timeline-layout.ts'

import { SEGMENT_INSET_X, SEGMENT_INSET_Y, SEGMENT_TALLY_MIN_WIDTH } from './config'

interface SegmentBoxProps {
  segment: Segment
  lane: Lane
  tally: Partial<Record<CardStatus, number>>
  headerHeight: number
}

export function SegmentBox({ segment, lane, tally, headerHeight }: SegmentBoxProps) {
  return (
    <div
      className="absolute rounded-lg border bg-muted/40"
      style={{
        left: segment.x + SEGMENT_INSET_X,
        top: segment.y + SEGMENT_INSET_Y,
        width: segment.width - 2 * SEGMENT_INSET_X,
        height: segment.height - 2 * SEGMENT_INSET_Y,
      }}
    >
      <div className="flex items-center gap-2 px-2.5" style={{ height: headerHeight + SEGMENT_INSET_Y }}>
        <span className="min-w-0 truncate text-xs font-medium">{lane.label}</span>
        <span className="tabular shrink-0 text-xs text-muted-foreground">{segment.count}</span>
        {segment.width >= SEGMENT_TALLY_MIN_WIDTH && (
          <span className="flex shrink-0 items-center gap-x-2 text-xs text-muted-foreground">
            {CARD_STATUSES.filter((s) => tally[s]).map((s) => (
              <span key={s} className="tabular inline-flex items-center gap-0.5">
                <StatusIcon status={s} className="size-3" />
                {tally[s]}
              </span>
            ))}
          </span>
        )}
        <Tooltip>
          <TooltipTrigger
            aria-label={`About ${lane.label}`}
            render={
              <button
                type="button"
                className="grid size-5 shrink-0 place-items-center rounded-sm text-muted-foreground outline-none hover:bg-background hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
              />
            }
          >
            <Info className="size-3.5" />
          </TooltipTrigger>
          <TooltipContent side="bottom" align="start" className="max-w-xs">
            {lane.summary}
          </TooltipContent>
        </Tooltip>
      </div>
    </div>
  )
}
