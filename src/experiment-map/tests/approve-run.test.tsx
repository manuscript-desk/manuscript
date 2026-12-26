// @vitest-environment jsdom
import '@/test/dom'

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { specHash } from '../canvas/model.ts'
import { card } from '../canvas/test-helpers.ts'
import type { PlannedCard, Spec } from '../canvas/types.ts'
import { ApproveRun, resetApprovalToasts, shortHash, specChanges, useRetireApprovalToasts } from '../components/approve-run'

const apply = vi.fn()
const toastSuccess = vi.fn()
const toastDismiss = vi.fn()

vi.mock('../canvas/client', () => ({ useCanvas: () => ({ apply }) }))
vi.mock('sonner', () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccess(...args),
    dismiss: (...args: unknown[]) => toastDismiss(...args),
  },
}))

const base: Spec = {
  repo: 'examples/audits',
  step: 'train',
  args: ['--fast'],
  view: 'all',
  feature: 'text',
  arm: 'baseline',
  seeds: [1, 2, 3],
  gpu: 'A100',
  timeout_s: 3600,
  cost_estimate_usd: 12.5,
  kill_rule: 'Stop if loss rises twice.',
  protocol_sha: 'abcdef1',
}

const proposed = (spec: Spec): PlannedCard => card({ id: 'c1', title: 'Audit run', status: 'proposed', spec })

beforeEach(() => {
  apply.mockReset()
  toastSuccess.mockReset()
  toastDismiss.mockReset()
  resetApprovalToasts()
})
afterEach(() => {
  resetApprovalToasts()
  vi.clearAllMocks()
})

async function open(c: PlannedCard) {
  const view = render(<ApproveRun card={c} />)
  fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
  const dialog = await screen.findByRole('dialog', { name: 'Approve this run?' })
  await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Approve run' }).hasAttribute('disabled')).toBe(false))
  return { view, dialog }
}

it('keeps the header and footer pinned inside a viewport-bounded modal dialog', async () => {
  const { dialog } = await open(proposed(base))
  expect(dialog.getAttribute('data-slot')).toBe('dialog-content')
  expect(dialog.getAttribute('data-agent-confirm')).toBe('Approves a compute run. Only the author may approve it.')
  expect(dialog.className).toContain('flex')
  expect(dialog.className).toContain('flex-col')
  expect(dialog.className).toContain('max-w-[min(26rem,calc(100vw-2rem))]!')
  expect(dialog.className).toContain('max-h-[min(85svh,36rem)]')
  expect(dialog.className).toContain('overflow-hidden')

  const header = dialog.querySelector('[data-slot=dialog-header]') as HTMLElement
  const body = dialog.querySelector('[data-slot=approve-run-body]') as HTMLElement
  const footer = dialog.querySelector('[data-slot=approve-run-footer]') as HTMLElement
  expect(header.className).toContain('shrink-0')
  expect(body.contains(header)).toBe(false)
  expect(within(header).getByText('Approve this run?')).toBeTruthy()
  expect(within(header).getByText('Your approval covers this exact spec. If the spec changes, you must approve again.')).toBeTruthy()

  expect(body.className).toContain('overflow-y-auto')
  expect(footer.className).toContain('shrink-0')
  expect(body.contains(footer)).toBe(false)
  expect(within(footer).getByRole('button', { name: 'Cancel' })).toBeTruthy()
  expect(within(footer).getByRole('button', { name: 'Approve run' })).toBeTruthy()
})

it('shows what changed, frames the superseded spec clearly and displays live terms beside Review the new spec', async () => {
  const nextSpec: Spec = { ...base, cost_estimate_usd: 40, seeds: [1, 2] }
  const nextHash = await specHash(nextSpec)
  const { view, dialog } = await open(proposed(base))
  view.rerender(<ApproveRun card={proposed(nextSpec)} />)

  const alert = await within(dialog).findByText('The spec changed. Review the new one before you approve.')
  const notice = alert.closest('[role=alert]') as HTMLElement
  expect(within(notice).getByText('Cost estimate')).toBeTruthy()
  expect(within(notice).getByText(/12\.50/)).toBeTruthy()
  expect(within(notice).getByText(/40\.00/)).toBeTruthy()
  expect(within(notice).getByText('Seeds')).toBeTruthy()

  const summary = dialog.querySelector('[data-slot=current-spec-summary]') as HTMLElement
  await waitFor(() => expect(summary.textContent).toContain(shortHash(nextHash)))
  expect(summary.textContent).toContain('40.00')
  const reviewButton = within(summary).getByRole('button', { name: 'Review the new spec' })
  expect(reviewButton.hasAttribute('disabled')).toBe(false)

  const superseded = dialog.querySelector('[data-slot=superseded-spec]') as HTMLElement
  expect(superseded.className).toContain('opacity-60')
  expect(within(superseded).getByText('Previous spec (superseded)')).toBeTruthy()
  expect(superseded.textContent).toContain('Previous spec hash')

  const header = dialog.querySelector('[data-slot=dialog-header]') as HTMLElement
  const body = dialog.querySelector('[data-slot=approve-run-body]') as HTMLElement
  const footer = dialog.querySelector('[data-slot=approve-run-footer]') as HTMLElement
  expect(header.className).toContain('shrink-0')
  expect(body.contains(header)).toBe(false)
  expect(within(header).getByText('Approve this run?')).toBeTruthy()
  expect(within(header).getByText('Your approval covers this exact spec. If the spec changes, you must approve again.')).toBeTruthy()
  expect(footer.className).toContain('shrink-0')
  expect(body.contains(footer)).toBe(false)
  expect(within(footer).getByRole('button', { name: 'Approve run' }).hasAttribute('disabled')).toBe(true)
  expect(within(footer).getByRole('button', { name: 'Cancel' }).hasAttribute('disabled')).toBe(false)

  fireEvent.click(reviewButton)
  await waitFor(() => expect(within(footer).getByRole('button', { name: 'Approve run' }).hasAttribute('disabled')).toBe(false))
  expect(dialog.querySelector('[data-slot=superseded-spec]')).toBeNull()
  expect(within(dialog).queryByText('Previous spec (superseded)')).toBeNull()
})

it('announces the saved decision with the exact spec hash', async () => {
  apply.mockResolvedValue({ ok: true })
  toastSuccess.mockReturnValue('toast-approve-1')
  const hash = await specHash(base)
  const { dialog } = await open(proposed(base))
  fireEvent.click(within(dialog).getByRole('button', { name: 'Approve run' }))

  await waitFor(() => expect(toastSuccess).toHaveBeenCalledTimes(1))
  expect(apply).toHaveBeenCalledWith([{ op: 'approve', id: 'c1', spec_hash: hash }], { quiet: true })
  const [title, options] = toastSuccess.mock.calls[0] as [string, { description: string }]
  expect(title).toBe('Run approved')
  expect(options.description).toContain(hash)
  expect(toastDismiss).not.toHaveBeenCalled()
})

it('dismisses the Run approved toast when the card leaves approved or its approval hash changes', async () => {
  apply.mockResolvedValue({ ok: true })
  toastSuccess.mockReturnValue('toast-approve-2')
  const hash = await specHash(base)
  const { view, dialog } = await open(proposed(base))
  fireEvent.click(within(dialog).getByRole('button', { name: 'Approve run' }))

  await waitFor(() => expect(toastSuccess).toHaveBeenCalledTimes(1))

  const approvedCard: PlannedCard = {
    ...proposed(base),
    status: 'approved',
    approval: { by: 'author', at: '2026-12-11T00:00:00Z', via: 'board-button', spec_hash: hash },
  }
  view.rerender(<ApproveRun card={approvedCard} />)
  expect(toastDismiss).not.toHaveBeenCalled()

  view.rerender(<ApproveRun card={proposed({ ...base, cost_estimate_usd: 40 })} />)
  await waitFor(() => expect(toastDismiss).toHaveBeenCalledWith('toast-approve-2'))
})

it('dismisses the Run approved toast via useRetireApprovalToasts even after ApproveRun unmounts', async () => {
  function ShellWatcher({ cards }: { cards: PlannedCard[] }) {
    useRetireApprovalToasts(cards)
    const c = cards[0]
    return c.status === 'proposed' ? <ApproveRun card={c} /> : null
  }

  apply.mockResolvedValue({ ok: true })
  toastSuccess.mockReturnValue('toast-approve-3')
  const hash = await specHash(base)
  const first = proposed(base)
  const view = render(<ShellWatcher cards={[first]} />)

  fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
  const dialog = await screen.findByRole('dialog', { name: 'Approve this run?' })
  await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Approve run' }).hasAttribute('disabled')).toBe(false))
  fireEvent.click(within(dialog).getByRole('button', { name: 'Approve run' }))
  await waitFor(() => expect(toastSuccess).toHaveBeenCalledTimes(1))

  const approvedCard: PlannedCard = {
    ...first,
    status: 'approved',
    approval: { by: 'author', at: '2026-12-11T00:00:00Z', via: 'board-button', spec_hash: hash },
  }
  view.rerender(<ShellWatcher cards={[approvedCard]} />)
  expect(toastDismiss).not.toHaveBeenCalled()

  view.rerender(<ShellWatcher cards={[{ ...approvedCard, approval: { ...approvedCard.approval!, spec_hash: 'deadbeef' } }]} />)
  await waitFor(() => expect(toastDismiss).toHaveBeenCalledWith('toast-approve-3'))
})

it('lists only the fields that differ between two specs', () => {
  expect(specChanges(base, { ...base, gpu: 'H100' })).toEqual([{ label: 'GPU', before: 'A100', after: 'H100' }])
  expect(specChanges(base, base)).toEqual([])
})
