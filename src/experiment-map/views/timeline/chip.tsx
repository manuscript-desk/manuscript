import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Slot, StatusBadge, StatusIcon, formatDate, laneLabel } from '@/experiment-map/components/experiment-meta'
import type { Card } from '@/experiment-map/canvas/types.ts'
import { MISSING, type Experiment } from '@/experiment-map/domain/experiments.ts'
import type { Placement } from '@/experiment-map/domain/timeline-layout.ts'
import type { Density } from '@/experiment-map/app-state'
import { useCanvas } from '@/experiment-map/canvas/client'
import { cn } from '@/lib/utils'

interface ChipProps {
  x: Experiment
  at: Placement
  size: { width: number; height: number }
  density: Density
  visible: boolean
  selected: boolean
  showGaps: boolean
  onSelect: (id: string) => void
}

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase())
    .join('')
}

function Owner({ people, showGaps }: { people: string[]; showGaps: boolean }) {
  const empty = people.length === 0
  if (empty && !showGaps) return null
  const text = empty ? '' : initials(people[0]) + (people.length > 1 ? `+${people.length - 1}` : '')
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            className={cn(
              cn('tabular grid shrink-0 place-items-center rounded-full border text-xs/none', empty ? 'size-3.5' : 'h-5 min-w-5 px-1'),
              empty
                ? cn('border-dashed', showGaps ? 'border-status-open' : 'border-border')
                : 'bg-muted text-muted-foreground',
            )}
          />
        }
      >
        <span aria-hidden={empty}>{text}</span>
        <span className="sr-only">{empty ? 'Who ran it: not recorded' : `Who ran it: ${people.join(', ')}`}</span>
      </TooltipTrigger>
      <TooltipContent>{empty ? 'Who ran it: not recorded' : people.join(', ')}</TooltipContent>
    </Tooltip>
  )
}

function ChipBody({ x, density, showGaps }: Pick<ChipProps, 'x' | 'density' | 'showGaps'>) {
  const none = x.models.length === 0 && x.datasets.length === 0
  const slots = none ? (
    <span
      className={cn(
        'block min-w-0 truncate rounded-sm text-xs italic text-muted-foreground',
        showGaps && 'w-fit max-w-full outline-1 outline-dashed -outline-offset-1 outline-status-open px-1 text-foreground',
      )}
    >
      no model, no dataset
    </span>
  ) : (
    <span className="flex min-w-0 items-center gap-2">
      <Slot label="Models" values={x.models} showGaps={showGaps} className="min-w-0 flex-[3_1_0%]" />
      <Slot label="Datasets" values={x.datasets} showGaps={showGaps} className="min-w-0 flex-[2_1_0%]" />
    </span>
  )
  if (density === 'compact') {
    return (
      <>
        <span className="flex items-center gap-1.5">
          <StatusIcon status={x.status} />
          <span className="min-w-0 flex-1 truncate text-xs font-medium">{x.title}</span>
          <Owner people={x.people} showGaps={showGaps} />
        </span>
        {slots}
      </>
    )
  }
  return (
    <>
      <span className="flex items-center gap-1.5">
        <span className="min-w-0 flex-1 truncate text-xs font-medium">{x.title}</span>
        <Owner people={x.people} showGaps={showGaps} />
      </span>
      <span className="flex items-center gap-2">
        <StatusBadge status={x.status} />
        <span className="tabular text-xs text-muted-foreground">{formatDate(x.start)}</span>
      </span>
      {slots}
      <span className="line-clamp-2 text-xs/4 text-muted-foreground">{x.result || 'No result recorded'}</span>
    </>
  )
}

function Preview({ x }: { x: Experiment }) {
  const { lanes } = useCanvas()
  return (
    <HoverCardContent side="bottom" align="start" className="flex w-80 flex-col gap-2">
      <div className="flex flex-col gap-1">
        <p className="text-sm font-medium">{x.title}</p>
        <p className="tabular text-xs text-muted-foreground">
          {formatDate(x.start)} · {laneLabel(x.lane, lanes)}
        </p>
        <StatusBadge status={x.status} className="self-start" />
      </div>
      {x.question && <p className="text-xs">{x.question}</p>}
      {x.result && <p className="line-clamp-3 text-xs text-muted-foreground">{x.result}</p>}
      {x.missing.length > 0 && (
        <p className="text-xs text-muted-foreground">Missing: {x.missing.map((m) => MISSING[m]).join(', ')}</p>
      )}
    </HoverCardContent>
  )
}

export function Chip({ x, at, size, density, visible, selected, showGaps, onSelect }: ChipProps) {
  const className = cn(
    'absolute z-[1] flex flex-col overflow-hidden rounded-lg border bg-card text-left text-card-foreground shadow-xs transition-[opacity,background-color,border-color] outline-none hover:border-foreground/30 hover:bg-muted focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50',
    density === 'compact' ? 'justify-center gap-0.5 px-2 py-1' : 'justify-between p-1.5',
    selected && 'border-foreground',
    !visible && 'opacity-25',
  )
  const props = {
    type: 'button' as const,
    className,
    style: { left: at.x, top: at.y, width: size.width, height: size.height },
    tabIndex: visible ? 0 : -1,
    onClick: () => onSelect(x.id),
  }
  const body = <ChipBody x={x} density={density} showGaps={showGaps} />
  if (!visible) return <button {...props}>{body}</button>
  return (
    <HoverCard>
      <HoverCardTrigger delay={250} closeDelay={80} render={<button {...props} />}>
        {body}
      </HoverCardTrigger>
      <Preview x={x} />
    </HoverCard>
  )
}

interface CardChipProps {
  card: Card
  at: Placement
  size: { width: number; height: number }
  density: Density
  visible: boolean
  selected: boolean
  onSelect: (id: string) => void
}

function CardChipBody({ card, density }: Pick<CardChipProps, 'card' | 'density'>) {
  if (card.kind === 'recorded') return (
    <>
      <span className="flex items-center gap-1.5"><StatusIcon status={card.status} /><span className="truncate text-xs font-medium">{card.title}</span></span>
      <span className="truncate text-xs">Recorded externally · {card.completedOn}</span>
      {density === 'detailed' && <span className="line-clamp-2 text-xs">{card.summary}</span>}
    </>
  )
  const none = !card.model && !card.dataset
  const slots = (
    <span className="flex min-w-0 items-center gap-2">
      {none ? (
        <span className="block min-w-0 truncate text-xs italic text-muted-foreground">no model, no dataset</span>
      ) : (
        <>
          <span className="min-w-0 flex-[3_1_0%] truncate text-xs text-muted-foreground">{card.model || 'no model'}</span>
          <span className="min-w-0 flex-[2_1_0%] truncate text-xs text-muted-foreground">{card.dataset || 'no dataset'}</span>
        </>
      )}
    </span>
  )
  if (density === 'compact') {
    return (
      <>
        <span className="flex items-center gap-1.5">
          <StatusIcon status={card.status} />
          <span className="min-w-0 flex-1 truncate text-xs font-medium">{card.title}</span>
        </span>
        {slots}
      </>
    )
  }
  return (
    <>
      <span className="min-w-0 truncate text-xs font-medium">{card.title}</span>
      <span className="flex items-center gap-2">
        <StatusBadge status={card.status} />
        <span className="tabular text-xs text-muted-foreground">{formatDate(card.updated.slice(0, 10))}</span>
      </span>
      {slots}
      <span className="line-clamp-2 text-xs/4 text-muted-foreground">{card.question || 'No question recorded'}</span>
    </>
  )
}

export function CardChip({ card, at, size, density, visible, selected, onSelect }: CardChipProps) {
  const { lanes } = useCanvas()
  const className = cn(
    'absolute z-[1] flex flex-col overflow-hidden rounded-lg border bg-card text-left text-card-foreground shadow-xs transition-[opacity,background-color,border-color] outline-none hover:border-foreground/30 hover:bg-muted focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50',
    density === 'compact' ? 'justify-center gap-0.5 px-2 py-1' : 'justify-between p-1.5',
    card.status === 'idea' && 'border-dashed',
    selected && 'border-foreground',
    !visible && 'opacity-25',
  )
  const props = {
    type: 'button' as const,
    className,
    style: { left: at.x, top: at.y, width: size.width, height: size.height },
    tabIndex: visible ? 0 : -1,
    onClick: () => onSelect(card.id),
  }
  const body = <CardChipBody card={card} density={density} />
  if (!visible) return <button {...props}>{body}</button>
  return (
    <HoverCard>
      <HoverCardTrigger delay={250} closeDelay={80} render={<button {...props} />}>
        {body}
      </HoverCardTrigger>
      <HoverCardContent side="bottom" align="start" className="flex w-80 flex-col gap-2">
        <div className="flex flex-col gap-1">
          <p className="text-sm font-medium">{card.title}</p>
          <p className="text-xs text-muted-foreground">{laneLabel(card.lane, lanes)}</p>
          <StatusBadge status={card.status} className="self-start" />
        </div>
        {card.kind === 'recorded' && <>
          <p className="text-xs">Recorded externally · {card.completedOn}</p>
          <p className="text-xs">{card.summary}</p>
          <p className="text-xs">{Object.entries(card.evidence.metrics).map(([k, v]) => `${k} ${v}`).join(' · ')}</p>
        </>}
        {card.question && <p className="text-xs">{card.question}</p>}
      </HoverCardContent>
    </HoverCard>
  )
}
