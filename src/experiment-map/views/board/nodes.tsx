import type { ReactNode } from 'react'
import { Cpu, Database, ExternalLink, Trash2, User, type LucideIcon } from 'lucide-react'
import { Position, NodeToolbar, type NodeProps } from '@xyflow/react'

import { useApp } from '@/experiment-map/app-state'
import { useCanvas } from '@/experiment-map/canvas/client'
import { useDraft } from '@/experiment-map/canvas/use-draft'
import { nodeId, TINTS, type PlannedCard, type Tint } from '@/experiment-map/canvas/types.ts'
import { BaseHandle } from '@/experiment-map/components/base-handle'
import { BaseNode, BaseNodeContent, BaseNodeHeader, BaseNodeHeaderTitle } from '@/experiment-map/components/base-node'
import { ApproveRun, shortHash } from '@/experiment-map/components/approve-run'
import { Slot, StatusBadge, StatusIcon, formatDate, laneLabel } from '@/experiment-map/components/experiment-meta'
import { formatUsd } from '@/experiment-map/components/spec-list'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { useChapter } from '@/experiment-map/chapter/client'
import { cn } from '@/lib/utils'

import { CARD_SIZE, EXPERIMENT_SIZE, LANE_LABEL_SIZE, type CardNode, type ExperimentNode, type LaneNode, type StickyNode } from './board-model'

function Handles() {
  return (
    <>
      <BaseHandle id="top" type="source" position={Position.Top} />
      <BaseHandle id="right" type="source" position={Position.Right} />
      <BaseHandle id="bottom" type="source" position={Position.Bottom} />
      <BaseHandle id="left" type="source" position={Position.Left} />
    </>
  )
}

function SlotLine({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <Icon className="size-3 shrink-0 text-muted-foreground" aria-hidden />
      {children}
    </div>
  )
}

export function ExperimentCard({ data }: NodeProps<ExperimentNode>) {
  const { select, visibleIds, showGaps } = useApp()
  const { lanes } = useCanvas()
  const x = useChapter().experiments.find((e) => e.id === data.experimentId)
  if (!x) return null
  const open = () => select(x.id)
  return (
    <BaseNode
      className={cn('flex w-[270px] flex-col overflow-hidden text-sm transition-opacity', !visibleIds.has(nodeId.experiment(x.id)) && 'opacity-25')}
      style={{ height: EXPERIMENT_SIZE.height }}
      onDoubleClick={open}
    >
      <BaseNodeHeader className="mb-0 items-start gap-2 py-1.5 pr-1.5">
        <StatusIcon status={x.status} className="mt-0.5" />
        <BaseNodeHeaderTitle className="line-clamp-2 text-sm leading-snug" title={x.title}>
          {x.title}
        </BaseNodeHeaderTitle>
        <Button variant="ghost" size="icon-xs" className="nodrag -my-0.5 shrink-0" aria-label={`Open ${x.title}`} onClick={open}>
          <ExternalLink />
        </Button>
      </BaseNodeHeader>
      <BaseNodeContent className="min-h-0 gap-y-0.5 px-3 pt-0 pb-2 text-xs leading-4 text-muted-foreground">
        <div className="flex min-w-0 gap-1.5">
          <span className="tabular shrink-0">{formatDate(x.start)}</span>
          <span aria-hidden>·</span>
          <span className="truncate" title={laneLabel(x.lane, lanes)}>
            {laneLabel(x.lane, lanes)}
          </span>
        </div>
        <SlotLine icon={User}>
          <Slot label="Who ran it" values={x.people} showGaps={showGaps} />
        </SlotLine>
        <SlotLine icon={Database}>
          <Slot label="Datasets" values={x.datasets} showGaps={showGaps} />
        </SlotLine>
        <SlotLine icon={Cpu}>
          <Slot label="Models" values={x.models} showGaps={showGaps} />
        </SlotLine>
      </BaseNodeContent>
      <Handles />
    </BaseNode>
  )
}

const shortNumber = (v: number) => String(Number(v.toPrecision(3)))
const day = (iso: string) => formatDate(iso.slice(0, 10))

function latestRun(card: PlannedCard) {
  return [...card.runs].sort((a, b) => a.started.localeCompare(b.started)).at(-1) ?? null
}

function specLine(card: PlannedCard): string | null {
  const s = card.spec
  if (!s) return null
  return `${s.step} · ${s.arm} · ${s.seeds.length} ${s.seeds.length === 1 ? 'seed' : 'seeds'} · ${s.gpu} · ${formatUsd(s.cost_estimate_usd)}`
}

function runLine(card: PlannedCard): string | null {
  const run = latestRun(card)
  if (!run) return null
  const when = run.finished ? day(run.finished) : 'not finished'
  const metrics = Object.entries(run.metrics)
    .slice(0, 2)
    .map(([k, v]) => `${k} ${shortNumber(v)}`)
  return [run.outcome, when, ...metrics].join(' · ')
}

export function CardFace({ data }: NodeProps<CardNode>) {
  const { selectCard, visibleIds } = useApp()
  const { snapshot, lanes } = useCanvas()
  const card = snapshot.cards.find((c) => c.id === data.cardId)
  if (!card) return null
  const recorded = card.kind === 'recorded'
  const spec = recorded ? null : specLine(card)
  const run = recorded ? null : runLine(card)
  const approved = !recorded && card.approval && (card.status === 'approved' || card.status === 'running')
  return (
    <BaseNode
      className={cn(
        'flex w-[270px] flex-col overflow-hidden text-sm transition-opacity',
        card.status === 'idea' && 'border-dashed',
        !visibleIds.has(nodeId.card(card.id)) && 'opacity-25',
      )}
      style={{ height: CARD_SIZE.height }}
    >
      <BaseNodeHeader className="mb-0 items-start gap-2 py-1.5 pr-1.5">
        <BaseNodeHeaderTitle className="line-clamp-2 text-sm leading-snug" title={card.title}>
          {card.title}
        </BaseNodeHeaderTitle>
        <Button variant="ghost" size="icon-xs" className="nodrag -my-0.5 shrink-0" aria-label={`Open ${card.title}`} onClick={() => selectCard(card.id)}>
          <ExternalLink />
        </Button>
      </BaseNodeHeader>
      <BaseNodeContent className="min-h-0 flex-1 gap-y-1 px-3 pt-0 pb-2 text-xs leading-4 text-muted-foreground">
        <div className="flex min-w-0 items-center gap-1.5">
          <StatusBadge status={card.status} className="shrink-0" />
          <span className="truncate" title={laneLabel(card.lane, lanes)}>
            {laneLabel(card.lane, lanes)}
          </span>
        </div>
        {recorded && <span className="text-xs font-medium text-foreground">Recorded externally · {card.completedOn}</span>}
        {recorded && Object.keys(card.evidence.metrics).length > 0 && (
          <span className="tabular truncate">
            {Object.entries(card.evidence.metrics).slice(0, 2).map(([k, v]) => `${k} ${shortNumber(v)}`).join(' · ')}
          </span>
        )}
        <p className="line-clamp-2 min-h-8">{recorded ? card.summary : card.question || <span className="italic">No question yet</span>}</p>
        {spec && (
          <p className="tabular truncate text-foreground" title={spec}>
            {spec}
          </p>
        )}
        {run && (
          <p className="tabular truncate" title={run}>
            {run}
          </p>
        )}
        <div className="mt-auto flex min-h-6 items-center">
          {card.status === 'proposed' && <ApproveRun card={card} size="xs" />}
          {approved && card.approval && (
            <span className="tabular truncate text-foreground">Approved by you, {day(card.approval.at)} · {shortHash(card.approval.spec_hash)}</span>
          )}
        </div>
      </BaseNodeContent>
      <Handles />
    </BaseNode>
  )
}

export function LaneLabel({ data }: NodeProps<LaneNode>) {
  return (
    <div
      className="flex items-baseline justify-between gap-2 border-b pb-1.5 text-sm"
      style={{ width: LANE_LABEL_SIZE.width, height: LANE_LABEL_SIZE.height }}
    >
      <span className="truncate font-medium" title={data.label}>
        {data.label}
      </span>
      <span className="tabular shrink-0 text-xs text-muted-foreground">{data.count}</span>
    </div>
  )
}

const TINT_CLASS: Record<Tint, { card: string; swatch: string }> = {
  yellow: { card: 'bg-yellow-100 border-yellow-200 dark:bg-amber-950/60 dark:border-amber-800/60', swatch: 'bg-yellow-200 dark:bg-amber-800' },
  blue: { card: 'bg-blue-100 border-blue-200 dark:bg-blue-950/60 dark:border-blue-800/60', swatch: 'bg-blue-200 dark:bg-blue-800' },
  green: { card: 'bg-green-100 border-green-200 dark:bg-green-950/60 dark:border-green-800/60', swatch: 'bg-green-200 dark:bg-green-800' },
  pink: { card: 'bg-pink-100 border-pink-200 dark:bg-pink-950/60 dark:border-pink-800/60', swatch: 'bg-pink-200 dark:bg-pink-800' },
  grey: { card: 'bg-zinc-100 border-zinc-200 dark:bg-zinc-800/60 dark:border-zinc-700', swatch: 'bg-zinc-300 dark:bg-zinc-600' },
}

export function StickyCard({ data }: NodeProps<StickyNode>) {
  const { apply } = useCanvas()
  const tint = TINT_CLASS[data.tint]
  const id = data.stickyId
  const text = useDraft(data.text, (next) => apply([{ op: 'edit-sticky', id, text: next }]))
  return (
    <BaseNode data-agent-hidden="" className={cn('w-[200px] p-1 text-neutral-900 shadow-sm dark:text-foreground', tint.card)}>
      <NodeToolbar className="flex items-center gap-1 rounded-lg border bg-popover p-1 shadow-md">
        {TINTS.map((t) => (
          <Button
            key={t}
            variant="ghost"
            size="icon-xs"
            aria-label={`Colour ${t}`}
            aria-pressed={data.tint === t}
            className={cn(data.tint === t && 'bg-muted')}
            onClick={() => void apply([{ op: 'edit-sticky', id, tint: t }])}
          >
            <span className={cn('size-3.5 rounded-full border border-black/10', TINT_CLASS[t].swatch)} />
          </Button>
        ))}
        <Button variant="ghost" size="icon-xs" aria-label="Delete note" onClick={() => void apply([{ op: 'delete-sticky', id }])}>
          <Trash2 />
        </Button>
      </NodeToolbar>
      <Textarea
        aria-label="Note text"
        placeholder="Write a note"
        value={text.value}
        onChange={(e) => text.change(e.target.value)}
        onBlur={text.flush}
        className="nodrag nowheel nopan min-h-24 resize-none border-0 bg-transparent px-2 py-1.5 text-sm text-neutral-900 shadow-none placeholder:text-neutral-500 focus-visible:ring-0 dark:bg-transparent dark:text-foreground dark:placeholder:text-muted-foreground"
      />
      <Handles />
    </BaseNode>
  )
}
