import { CircleAlert, LayoutDashboard, Undo2 } from 'lucide-react'
import { useState } from 'react'

import { useApp } from '@/experiment-map/app-state'
import { ApproveRun, shortHash, useSpecHash } from '@/experiment-map/components/approve-run'
import { Meta, StatusBadge, formatDate, laneLabel } from '@/experiment-map/components/experiment-meta'
import { SpecList } from '@/experiment-map/components/spec-list'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Textarea } from '@/components/ui/textarea'
import { CARD_STATUS_TEXT } from '@/experiment-map/domain/card-status.ts'
import { useCanvas } from '@/experiment-map/canvas/client'
import { useDraft } from '@/experiment-map/canvas/use-draft'
import type { PlannedCard, RecordedCard, CardFields, Run } from '@/experiment-map/canvas/types.ts'

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold">{title}</h3>
      {children}
    </section>
  )
}

const NUMBER = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 4 })
const day = (iso: string) => formatDate(iso.slice(0, 10))
const STAMP = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' })
const stamp = (iso: string) => {
  const at = new Date(iso)
  return Number.isNaN(at.getTime()) ? formatDate(iso.slice(0, 10)) : `${formatDate(iso.slice(0, 10))}, ${STAMP.format(at)}`
}

function Field({
  card,
  field,
  label,
  multiline = false,
  required = false,
  editable,
}: {
  card: PlannedCard
  field: Exclude<keyof CardFields, 'lane'>
  label: string
  multiline?: boolean
  required?: boolean
  editable: boolean
}) {
  const { apply } = useCanvas()
  const draft = useDraft(card[field], (next) => {
    if (required && !next.trim()) return
    return apply([{ op: 'edit-card', id: card.id, fields: { [field]: next } }])
  })
  if (!editable) {
    return card[field] ? (
      <p className="text-sm leading-relaxed whitespace-pre-line">{card[field]}</p>
    ) : (
      <p className="text-sm text-muted-foreground">Not recorded.</p>
    )
  }
  const shared = {
    'aria-label': label,
    value: draft.value,
    onChange: (e: { target: { value: string } }) => draft.change(e.target.value),
    onBlur: draft.flush,
  }
  return multiline ? <Textarea {...shared} rows={3} /> : <Input {...shared} maxLength={required ? 120 : undefined} />
}

function LaneField({ card, editable }: { card: PlannedCard; editable: boolean }) {
  const { lanes, apply } = useCanvas()
  if (!editable) return <span className="text-sm">{laneLabel(card.lane, lanes)}</span>
  return (
    <Select
      value={card.lane}
      onValueChange={(lane) => lane && void apply([{ op: 'edit-card', id: card.id, fields: { lane } }])}
      items={lanes.map((l) => ({ value: l.id, label: l.label }))}
    >
      <SelectTrigger size="sm" aria-label="Line of work" className="w-full max-w-72">
        <SelectValue />
      </SelectTrigger>
      <SelectContent alignItemWithTrigger={false}>
        <SelectGroup>
          {lanes.map((l) => (
            <SelectItem key={l.id} value={l.id}>
              {l.label}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  )
}

function Pairs({ values }: { values: Record<string, number> }) {
  const entries = Object.entries(values)
  if (!entries.length) return <span className="text-muted-foreground">None</span>
  return (
    <span className="flex flex-col">
      {entries.map(([k, v]) => (
        <span key={k} className="tabular whitespace-nowrap">
          {k} {NUMBER.format(v)}
        </span>
      ))}
    </span>
  )
}

function RunsTable({ runs }: { runs: Run[] }) {
  if (!runs.length) return <p className="text-sm text-muted-foreground">No runs yet.</p>
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Started</TableHead>
          <TableHead>Finished</TableHead>
          <TableHead>Outcome</TableHead>
          <TableHead>Metrics</TableHead>
          <TableHead>Counts</TableHead>
          <TableHead>Results path</TableHead>
          <TableHead>Sha</TableHead>
          <TableHead>App id</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {runs.map((r) => (
          <TableRow key={r.app_id}>
            <TableCell className="tabular whitespace-nowrap">{day(r.started)}</TableCell>
            <TableCell className="tabular whitespace-nowrap">{r.finished ? day(r.finished) : 'Not finished'}</TableCell>
            <TableCell>{r.outcome}</TableCell>
            <TableCell className="text-xs">
              <Pairs values={r.metrics} />
            </TableCell>
            <TableCell className="text-xs">
              <Pairs values={r.counts} />
            </TableCell>
            <TableCell className="font-mono text-xs break-all whitespace-normal">{r.results_path}</TableCell>
            <TableCell className="font-mono text-xs">{r.sha}</TableCell>
            <TableCell className="font-mono text-xs break-all whitespace-normal">{r.app_id}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

function ApprovalSection({ card }: { card: PlannedCard }) {
  const { apply } = useCanvas()
  const [error, setError] = useState<string | null>(null)
  const hash = useSpecHash(card.spec)

  if (card.approval) {
    const a = card.approval
    return (
      <div className="flex flex-col gap-2">
        <dl className="flex flex-col gap-1.5">
          <Meta label="Approved by">You</Meta>
          <Meta label="When">
            <span className="tabular">{day(a.at)}</span>
          </Meta>
          <Meta label="Spec hash">
            <code className="font-mono text-xs break-all">{a.spec_hash}</code>
          </Meta>
        </dl>
        {card.status === 'approved' && (
          <div data-agent-confirm="Withdraws an approval. Only the author may do it." className="flex flex-col items-start gap-1.5">
            <Button
              variant="outline"
              size="sm"
              onClick={async () => {
                const res = await apply([{ op: 'revoke', id: card.id }], { quiet: true })
                setError(res.ok ? null : res.errors.join(' '))
              }}
            >
              <Undo2 data-icon="inline-start" />
              Revoke approval
            </Button>
            {error && (
              <p role="alert" className="flex items-start gap-1.5 text-xs text-foreground">
                <CircleAlert className="mt-px size-3.5 shrink-0 text-destructive" aria-hidden />
                {error}
              </p>
            )}
          </div>
        )}
      </div>
    )
  }
  if (card.status === 'proposed' && card.spec) {
    return (
      <div className="flex flex-col items-start gap-2">
        <p className="text-sm text-muted-foreground">
          Waiting for you. Spec hash <code className="tabular font-mono">{hash ? shortHash(hash) : 'working it out'}</code>.
        </p>
        <ApproveRun card={card} />
      </div>
    )
  }
  return <p className="text-sm text-muted-foreground">Nothing to approve.</p>
}

function RecordedCardBody({ card }: { card: RecordedCard }) {
  return (
    <>
      <p className="rounded-md border p-3 text-sm">Recorded from an external run. Not launched through Manuscript approval.</p>
      <Section title="Summary"><p className="break-words">{card.summary}</p></Section>
      <Section title="Evidence">
        <dl className="flex flex-col gap-2 break-words">
          <Meta label="Completed">{card.completedOn}</Meta>
          <Meta label="Repository"><span className="[overflow-wrap:anywhere]">{card.evidence.repo}</span></Meta>
          <Meta label="SHA"><span className="[overflow-wrap:anywhere]">{card.evidence.sha ?? 'Not recorded'}</span></Meta>
          <Meta label="Results path"><span className="[overflow-wrap:anywhere]">{card.evidence.results_path}</span></Meta>
          <Meta label="Metrics"><Pairs values={card.evidence.metrics} /></Meta>
          <Meta label="Counts"><Pairs values={card.evidence.counts} /></Meta>
        </dl>
      </Section>
      <dl className="flex flex-col gap-2">
        <Meta label="Question">{card.question || 'Not recorded'}</Meta>
        <Meta label="Dataset">{card.dataset || 'Not recorded'}</Meta>
        <Meta label="Model">{card.model || 'Not recorded'}</Meta>
      </dl>
    </>
  )
}

function PlannedCardBody({ card }: { card: PlannedCard }) {
  const hash = useSpecHash(card.spec)
  const editable = card.status === 'idea' || card.status === 'proposed'
  return (
    <>
      <Section title="Title">
        <Field card={card} field="title" label="Title" required editable={editable} />
      </Section>
      <Section title="Line of work">
        <LaneField card={card} editable={editable} />
      </Section>
      <Section title="Question">
        <Field card={card} field="question" label="Question" multiline editable={editable} />
      </Section>
      <Section title="Dataset">
        <Field card={card} field="dataset" label="Dataset" editable={editable} />
      </Section>
      <Section title="Model">
        <Field card={card} field="model" label="Model" editable={editable} />
      </Section>
      <Section title="Spec">
        {card.spec ? <SpecList spec={card.spec} hash={hash ?? undefined} /> : <p className="text-sm text-muted-foreground">No spec yet.</p>}
      </Section>
      <Section title="Approval">
        <ApprovalSection card={card} />
      </Section>
      <Section title="Runs">
        <RunsTable runs={card.runs} />
      </Section>
    </>
  )
}

export function CardSheet() {
  const { selectedCard: card, selectCard, showCardOnBoard } = useApp()
  const { lanes } = useCanvas()

  return (
    <Sheet modal={false} open={card !== null} onOpenChange={(open) => !open && selectCard(null)}>
      <SheetContent side="right" className="gap-0 data-[side=right]:w-[40rem] data-[side=right]:sm:max-w-[40rem] max-w-full">
        {card && (
          <>
            <SheetHeader className="gap-2 border-b pr-12">
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge status={card.status} />
                <span className="text-xs text-muted-foreground">{CARD_STATUS_TEXT[card.status].meaning}</span>
              </div>
              <SheetTitle className="text-lg leading-snug">{card.title}</SheetTitle>
              <SheetDescription>
                {laneLabel(card.lane, lanes)} · Created <span className="tabular">{day(card.created)}</span>
              </SheetDescription>
            </SheetHeader>

            <div data-agent-hidden="" className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4">
              {card.kind === 'recorded' ? <RecordedCardBody card={card} /> : <PlannedCardBody card={card} />}
              <Section title="Log">
                {card.log.length === 0 ? (
                  <p className="text-sm text-muted-foreground">Nothing logged yet.</p>
                ) : (
                  <ul className="@container flex flex-col gap-2.5">
                    {card.log.map((entry, i) => (
                      <li key={i} className="grid grid-cols-1 gap-x-3 gap-y-0.5 text-sm break-words @sm:grid-cols-[10rem_4rem_1fr]">
                        <span className="tabular text-muted-foreground">{stamp(entry.at)}</span>
                        <span className="text-muted-foreground">{entry.by === 'author' ? 'You' : 'Agent'}</span>
                        <span className="min-w-0 leading-relaxed break-words whitespace-pre-line">{entry.text}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </Section>
            </div>

            <SheetFooter className="mt-0 flex-row flex-wrap items-center gap-2 border-t">
              <Button variant="outline" size="sm" onClick={() => showCardOnBoard(card.id)}>
                <LayoutDashboard data-icon="inline-start" />
                Show on board
              </Button>
              <code className="ml-auto font-mono text-xs text-muted-foreground">canvas/cards/{card.id}.json</code>
            </SheetFooter>
          </>
        )}
      </SheetContent>
    </Sheet>
  )
}
