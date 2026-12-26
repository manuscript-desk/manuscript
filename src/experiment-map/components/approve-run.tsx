import { BadgeCheck, CircleAlert, TriangleAlert } from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'

import { useCanvas } from '@/experiment-map/canvas/client'
import { specHash } from '@/experiment-map/canvas/model.ts'
import type { Card, PlannedCard, Spec } from '@/experiment-map/canvas/types.ts'
import { SpecList, formatUsd } from '@/experiment-map/components/spec-list'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'

type ApprovalToastEntry = {
  toastId: string | number
  specHash: string
}

const activeApprovalToasts = new Map<string, ApprovalToastEntry>()

function dismissApprovalToast(cardId: string, toastId?: string | number) {
  const entry = activeApprovalToasts.get(cardId)
  if (!entry) return
  if (toastId !== undefined && entry.toastId !== toastId) return
  toast.dismiss(entry.toastId)
  activeApprovalToasts.delete(cardId)
}

function clearApprovalToastRecord(cardId: string, toastId: string | number) {
  if (activeApprovalToasts.get(cardId)?.toastId === toastId) {
    activeApprovalToasts.delete(cardId)
  }
}

export function resetApprovalToasts() {
  activeApprovalToasts.clear()
}

export function useRetireApprovalToasts(cards: readonly Card[]) {
  useEffect(() => {
    for (const [cardId, entry] of Array.from(activeApprovalToasts.entries())) {
      const card = cards.find((c) => c.id === cardId)
      const stillValid =
        card !== undefined && card.kind !== 'recorded' && card.status === 'approved' && card.approval?.spec_hash === entry.specHash
      if (!stillValid) dismissApprovalToast(cardId, entry.toastId)
    }
  }, [cards])
}

export function useSpecHash(spec: PlannedCard['spec']): string | null {
  const [state, setState] = useState<{ key: string; hash: string } | null>(null)
  const key = spec ? JSON.stringify(spec) : ''
  useEffect(() => {
    if (!spec) return
    let live = true
    void specHash(spec).then((hash) => live && setState({ key, hash }))
    return () => {
      live = false
    }
  }, [spec, key])
  return state && state.key === key ? state.hash : null
}

export function shortHash(hash: string): string {
  return hash.slice(0, 12)
}

const APPROVE_NOTICE = "Approves a compute run. Only the author may approve it."

type Frozen = { spec: Spec; hash: string }

const SPEC_FIELDS: [keyof Spec, string][] = [
  ['repo', 'Repo'],
  ['step', 'Step'],
  ['args', 'Args'],
  ['view', 'View'],
  ['feature', 'Feature'],
  ['arm', 'Arm'],
  ['seeds', 'Seeds'],
  ['gpu', 'GPU'],
  ['timeout_s', 'Timeout'],
  ['cost_estimate_usd', 'Cost estimate'],
  ['kill_rule', 'Kill rule'],
  ['protocol_sha', 'Protocol sha'],
]

function fieldText(key: keyof Spec, value: Spec[keyof Spec]): string {
  if (Array.isArray(value)) return value.length ? value.join(key === 'args' ? ' ' : ', ') : 'None'
  if (key === 'cost_estimate_usd') return formatUsd(value as number)
  if (key === 'timeout_s') return `${value} s`
  return String(value)
}

export function specChanges(before: Spec, after: Spec): { label: string; before: string; after: string }[] {
  return SPEC_FIELDS.flatMap(([key, label]) =>
    JSON.stringify(before[key]) === JSON.stringify(after[key])
      ? []
      : [{ label, before: fieldText(key, before[key]), after: fieldText(key, after[key]) }],
  )
}

function ChangedSpec({ frozen, current, currentHash }: { frozen: Frozen; current: Spec | null; currentHash: string | null }) {
  const changes = current ? specChanges(frozen.spec, current) : []
  return (
    <div role="alert" className="flex flex-col gap-2 rounded-md border bg-muted/50 p-2.5 text-xs">
      <p className="flex items-start gap-1.5 font-medium text-foreground">
        <TriangleAlert className="mt-px size-3.5 shrink-0 text-status-open" aria-hidden />
        The spec changed. Review the new one before you approve.
      </p>
      <dl className="flex flex-col gap-1 text-muted-foreground">
        <div className="flex flex-wrap gap-x-2">
          <dt>You were reviewing</dt>
          <dd>
            <code className="tabular font-mono text-foreground">{shortHash(frozen.hash)}</code>
          </dd>
        </div>
        <div className="flex flex-wrap gap-x-2">
          <dt>The card now has</dt>
          <dd>
            <code className="tabular font-mono text-foreground">{currentHash ? shortHash(currentHash) : 'working it out'}</code>
          </dd>
        </div>
      </dl>
      {changes.length > 0 && (
        <ul className="flex flex-col gap-1.5 break-words">
          {changes.map((c) => (
            <li key={c.label} className="flex flex-col">
              <span className="font-medium text-foreground">{c.label}</span>
              <span className="text-muted-foreground line-through decoration-1">{c.before}</span>
              <span className="text-foreground">{c.after}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function ApproveRun({ card, size = 'sm' }: { card: PlannedCard; size?: 'xs' | 'sm' }) {
  const { apply } = useCanvas()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [refused, setRefused] = useState(false)
  const [reviewed, setReviewed] = useState<Spec | null>(null)
  const hash = useSpecHash(card.spec)
  const reviewedHash = useSpecHash(reviewed)
  const frozen: Frozen | null = reviewed && reviewedHash ? { spec: reviewed, hash: reviewedHash } : null

  useEffect(() => {
    const entry = activeApprovalToasts.get(card.id)
    if (!entry) return
    if (card.status === 'approved' && card.approval?.spec_hash === entry.specHash) return
    dismissApprovalToast(card.id, entry.toastId)
  }, [card.id, card.status, card.approval?.spec_hash])

  if (card.status !== 'proposed' || !card.spec) return null

  const changed = open && !!frozen && (refused || (!!hash && hash !== frozen.hash))

  const review = () => {
    if (!hash || !card.spec) return
    setReviewed(card.spec)
    setRefused(false)
    setError(null)
  }

  const approve = async () => {
    if (!frozen || changed) return
    setBusy(true)
    setError(null)
    const res = await apply([{ op: 'approve', id: card.id, spec_hash: frozen.hash }], { quiet: true })
    setBusy(false)
    if (res.ok) {
      setOpen(false)
      dismissApprovalToast(card.id)
      const toastId = toast.success('Run approved', {
        description: `Saved your approval of ${card.title} on spec hash ${frozen.hash}.`,
        duration: 10000,
        onDismiss: () => clearApprovalToastRecord(card.id, toastId),
        onAutoClose: () => clearApprovalToastRecord(card.id, toastId),
      })
      activeApprovalToasts.set(card.id, { toastId, specHash: frozen.hash })
    } else if (res.code === 'conflict') setRefused(true)
    else setError(res.errors.join(' '))
  }

  return (
    <div data-agent-confirm={APPROVE_NOTICE} className="nodrag nowheel" onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next)
          setReviewed(next ? card.spec : null)
          setRefused(false)
          setError(null)
        }}
      >
        <DialogTrigger render={<Button variant="default" size={size} />}>
          <BadgeCheck data-icon="inline-start" />
          Approve
        </DialogTrigger>
        <DialogContent
          showCloseButton={false}
          data-agent-confirm={APPROVE_NOTICE}
          className="flex max-h-[min(85svh,36rem)] w-[26rem] max-w-[min(26rem,calc(100vw-2rem))]! flex-col gap-0 overflow-hidden p-0"
        >
          <DialogHeader className="shrink-0 gap-1 border-b px-4 py-3">
            <DialogTitle>Approve this run?</DialogTitle>
            <DialogDescription>
              Your approval covers this exact spec. If the spec changes, you must approve again.
            </DialogDescription>
          </DialogHeader>
          <div data-slot="approve-run-body" className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto px-4 py-3">
            {changed && frozen && (
              <>
                <ChangedSpec frozen={frozen} current={card.spec} currentHash={hash} />
                <div
                  data-slot="current-spec-summary"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/30 px-2.5 py-2 text-xs"
                >
                  <p className="min-w-0 text-muted-foreground">
                    <span className="font-medium text-foreground">Current spec</span>
                    <span className="mx-1">·</span>
                    <code className="tabular font-mono text-foreground">{hash ? shortHash(hash) : 'working it out'}</code>
                    <span className="mx-1">·</span>
                    <span className="tabular font-medium text-foreground">{formatUsd(card.spec.cost_estimate_usd)}</span> estimated
                  </p>
                  <Button variant="outline" size="xs" disabled={!hash} onClick={review}>
                    Review the new spec
                  </Button>
                </div>
              </>
            )}
            {frozen ? (
              <div
                data-slot={changed ? 'superseded-spec' : 'active-spec'}
                className={changed ? 'flex flex-col gap-2 border-t pt-2.5 opacity-60' : 'flex flex-col gap-2'}
              >
                {changed && <p className="text-xs font-medium text-muted-foreground">Previous spec (superseded)</p>}
                <SpecList spec={frozen.spec} />
                <p className="text-xs text-muted-foreground">
                  {changed ? 'Previous spec hash ' : 'Spec hash '}
                  <code className="tabular font-mono" title={frozen.hash}>{shortHash(frozen.hash)}</code>
                  <span className="mx-1">·</span>
                  <span className="tabular">{formatUsd(frozen.spec.cost_estimate_usd)}</span> estimated
                </p>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">
                Spec hash <code className="tabular font-mono">working it out</code>
                <span className="mx-1">·</span>
                <span className="tabular">not yet known</span> estimated
              </p>
            )}
            {error && (
              <p role="alert" className="flex items-start gap-1.5 text-xs text-foreground">
                <CircleAlert className="mt-px size-3.5 shrink-0 text-destructive" aria-hidden />
                {error}
              </p>
            )}
          </div>
          <div data-slot="approve-run-footer" className="flex shrink-0 justify-end gap-2 border-t bg-muted/40 px-4 py-3">
            <Button variant="outline" size="sm" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button size="sm" disabled={!frozen || changed || busy} onClick={approve}>
              Approve run
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
