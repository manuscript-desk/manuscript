import { Badge } from '@/components/ui/badge'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { HANDOFFS } from '@/experiment-map/domain/experiments.ts'
import type { Segment, TimelineLayout } from '@/experiment-map/domain/timeline-layout.ts'

import { SEGMENT_INSET_X, SEGMENT_INSET_Y } from './config'

export interface Link {
  key: string
  d: string
  label: { x: number; y: number; align: 'center' | 'start' | 'end' }
  text: string
  quote: string
}

const HEADER_NEED = 240

const labelWidth = (text: string) => text.length * 6.4 + 24

function route(a: Segment, b: Segment, headerHeight: number, text: string) {
  const aRight = a.x + a.width - SEGMENT_INSET_X
  const bLeft = b.x + SEGMENT_INSET_X
  const headerY = (s: Segment) => s.y + SEGMENT_INSET_Y + (headerHeight + SEGMENT_INSET_Y) / 2
  const w = labelWidth(text)

  if (bLeft >= aRight) {
    const x1 = aRight
    const y1 = headerY(a)
    const x2 = bLeft
    const y2 = headerY(b)
    const off = Math.max(12, (x2 - x1) / 2)
    const d = `M${x1},${y1} C${x1 + off},${y1} ${x2 - off},${y2} ${x2},${y2}`
    const gap = x2 - x1
    if (gap >= w + 16) return { d, label: { x: (x1 + x2) / 2, y: (y1 + y2) / 2, align: 'center' as const } }
    if (a.width >= w + HEADER_NEED + 16) return { d, label: { x: x1 - 8, y: y1, align: 'end' as const } }
    if (b.width >= w + HEADER_NEED + 16) return { d, label: { x: b.x + b.width - SEGMENT_INSET_X - 8, y: y2, align: 'end' as const } }
    return { d, label: { x: x1 + 8, y: y1 + (y2 >= y1 ? 22 : -22), align: 'start' as const } }
  }

  const down = b.y >= a.y
  const x1 = Math.max(a.x + SEGMENT_INSET_X + 16, aRight - 24)
  const x2 = Math.min(bLeft + 24, b.x + b.width - SEGMENT_INSET_X - 16)
  const y1 = down ? a.y + a.height - SEGMENT_INSET_Y : a.y + SEGMENT_INSET_Y
  const y2 = down ? b.y + SEGMENT_INSET_Y : b.y + b.height - SEGMENT_INSET_Y
  const off = Math.max(8, Math.abs(y2 - y1) / 2)
  const dir = down ? 1 : -1
  const d = `M${x1},${y1} C${x1},${y1 + dir * off} ${x2},${y2 - dir * off} ${x2},${y2}`
  return { d, label: { x: aRight + 8, y: y1 - dir * 14, align: 'start' as const } }
}

export function computeLinks(layout: TimelineLayout, headerHeight: number): Link[] {
  const out: Link[] = []
  for (const h of HANDOFFS) {
    const a = layout.segments.find((s) => s.id === h.from)
    const b = layout.segments.find((s) => s.id === h.to)
    if (!a || !b) continue
    out.push({ key: `${h.from}>${h.to}`, text: h.label, quote: h.quote, ...route(a, b, headerHeight, h.label) })
  }
  return out
}

const ALIGN = {
  center: '-translate-x-1/2 -translate-y-1/2',
  start: '-translate-y-1/2',
  end: '-translate-x-full -translate-y-1/2',
}

export function Handoffs({ links, width, height }: { links: Link[]; width: number; height: number }) {
  return (
    <>
      <svg className="pointer-events-none absolute inset-0 z-0" width={width} height={height} aria-hidden>
        {links.map((l) => (
          <path key={l.key} d={l.d} fill="none" strokeWidth={1.5} strokeDasharray="5 4" className="stroke-muted-foreground/70" />
        ))}
      </svg>
      {links.map((l) => (
        <div key={l.key} className={`absolute z-10 ${ALIGN[l.label.align]}`} style={{ left: l.label.x, top: l.label.y }}>
          <Tooltip>
            <TooltipTrigger render={<Badge variant="outline" tabIndex={0} className="bg-background" />}>{l.text}</TooltipTrigger>
            <TooltipContent className="max-w-sm">{l.quote}</TooltipContent>
          </Tooltip>
        </div>
      ))}
    </>
  )
}
