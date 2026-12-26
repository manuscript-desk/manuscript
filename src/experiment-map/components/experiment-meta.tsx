import { BadgeCheck, Ban, CircleCheck, CircleDashed, CircleDot, CircleStop, CircleX, Hourglass, Lightbulb, LoaderCircle, type LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'

import { Badge } from '@/components/ui/badge'
import type { CardStatus } from '@/experiment-map/canvas/types.ts'
import { CARD_STATUS_TEXT } from '@/experiment-map/domain/card-status.ts'
import { type Experiment } from '@/experiment-map/domain/experiments.ts'
import { cn } from '@/lib/utils'

export const STATUS_ICON: Record<CardStatus, LucideIcon> = {
  idea: Lightbulb,
  proposed: Hourglass,
  approved: BadgeCheck,
  running: LoaderCircle,
  pass: CircleCheck,
  fail: CircleX,
  killed: CircleStop,
  void: Ban,
  'not-run': CircleDashed,
  open: CircleDot,
}

export const STATUS_TEXT: Record<CardStatus, string> = {
  idea: 'text-status-idea',
  proposed: 'text-status-proposed',
  approved: 'text-status-approved',
  running: 'text-status-running',
  pass: 'text-status-pass',
  fail: 'text-status-fail',
  killed: 'text-status-killed',
  void: 'text-status-void',
  'not-run': 'text-status-not-run',
  open: 'text-status-open',
}

const STATUS_BADGE: Record<CardStatus, string> = {
  idea: 'border-dashed border-status-idea/50 bg-transparent text-foreground',
  proposed: 'bg-status-proposed/10 text-foreground',
  approved: 'bg-status-approved/10 text-foreground',
  running: 'bg-status-running/10 text-foreground',
  pass: 'bg-status-pass/10 text-foreground',
  fail: 'bg-status-fail/10 text-foreground',
  killed: 'bg-status-killed text-background',
  void: 'bg-muted text-muted-foreground line-through decoration-1',
  'not-run': 'border-dashed border-border bg-transparent text-muted-foreground',
  open: 'bg-status-open/10 text-foreground',
}

export function StatusIcon({ status, className }: { status: CardStatus; className?: string }) {
  const Icon = STATUS_ICON[status]
  return <Icon aria-label={CARD_STATUS_TEXT[status].label} className={cn('size-3.5 shrink-0', STATUS_TEXT[status], className)} />
}

export function StatusBadge({ status, className }: { status: CardStatus; className?: string }) {
  const Icon = STATUS_ICON[status]
  return (
    <Badge variant="outline" className={cn('border-transparent', STATUS_BADGE[status], className)}>
      <Icon data-icon="inline-start" className={status === 'killed' ? undefined : STATUS_TEXT[status]} />
      {CARD_STATUS_TEXT[status].label}
    </Badge>
  )
}

const EMPTY_TEXT: Record<string, string> = {
  Who: 'no owner',
  'Who ran it': 'no owner',
  Datasets: 'no dataset',
  Models: 'no model',
}

export function Slot({
  label,
  values,
  showGaps,
  empty: emptyText = EMPTY_TEXT[label] ?? 'not recorded',
  className,
}: {
  label: string
  values: string[]
  showGaps: boolean
  empty?: string
  className?: string
}) {
  const empty = values.length === 0
  return (
    <span
      title={`${label}: ${empty ? 'not recorded' : values.join(', ')}`}
      className={cn(
        'block min-w-0 overflow-hidden text-ellipsis whitespace-nowrap rounded-sm text-xs',
        'text-muted-foreground',
        empty && 'italic',
        empty && showGaps && 'outline-1 outline-dashed -outline-offset-1 outline-status-open px-1 text-foreground',
        className,
      )}
    >
      <span className="sr-only">{label}: </span>
      {empty ? emptyText : values.join(', ')}
    </span>
  )
}

const MONTH = new Intl.DateTimeFormat('en-GB', { month: 'short', year: 'numeric' })
const DAY = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })

export function formatDate(iso: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
    const d = new Date(`${iso}T00:00:00`)
    return Number.isNaN(d.getTime()) ? iso : DAY.format(d)
  }
  if (/^\d{4}-\d{2}$/.test(iso)) {
    const d = new Date(`${iso}-01T00:00:00`)
    return Number.isNaN(d.getTime()) ? iso : MONTH.format(d)
  }
  return iso
}

export function formatMonth(month: string): string {
  const d = new Date(`${month}-01T00:00:00`)
  return Number.isNaN(d.getTime()) ? month : MONTH.format(d)
}

export function formatSpan(x: Experiment): string {
  return x.end ? `${formatDate(x.start)} – ${formatDate(x.end)}` : formatDate(x.start)
}

export function laneLabel(id: string, lanes: readonly { id: string; label: string }[]): string {
  return lanes.find((l) => l.id === id)?.label ?? id
}

export function Meta({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[7rem_1fr] gap-3 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  )
}
