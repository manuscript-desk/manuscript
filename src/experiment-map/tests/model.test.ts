import { describe, expect, it } from 'vitest'
import { applyOps, canvasRev, emptyBoard, integrityErrors, parseOps, privacyErrors, schemaErrors, specHash } from '../canvas/model.ts'
import type { Actor, Canvas, Op, OpContext, PlannedCard, RecordExternalInput } from '../canvas/types.ts'
import { projectOp } from '../canvas/merge.ts'
import { external, recorded } from '../canvas/test-helpers.ts'
import { runFor, spec } from './helpers.ts'

const experimentIds = new Set(['exp-a', 'exp-b'])
const chapterLaneIds = new Set(['bilayer-sweep', 'other'])
const ctx = (actor: Actor = 'agent', now = '2026-11-23T10:00:00.000Z'): OpContext => ({ actor, now, experimentIds, chapterLaneIds })
const plannedCard = (c: Canvas): PlannedCard => {
  const card = c.cards[0]
  if (card.kind === 'recorded') throw new Error('Expected planned card')
  return card
}
const empty = (): Canvas => ({ board: emptyBoard(), cards: [] })
const addCard = (id = 'c1'): Op => ({ op: 'add-card', card: { id, title: 'Card', lane: 'bilayer-sweep' } })

async function ok(canvas: Canvas, ops: Op[], actor: Actor = 'agent', now?: string): Promise<Canvas> {
  const r = await applyOps(canvas, ops, ctx(actor, now))
  if (!r.ok) throw new Error(r.errors.join('\n'))
  return r.canvas
}
const bad = async (canvas: Canvas, ops: Op[], actor: Actor = 'agent') => {
  const r = await applyOps(canvas, ops, ctx(actor))
  if (r.ok) throw new Error('expected a failure')
  return r
}
const proposed = async () => ok(empty(), [addCard(), { op: 'set-spec', id: 'c1', spec: spec() }])
const approved = async () => ok(await proposed(), [{ op: 'approve', id: 'c1', spec_hash: await specHash(spec()) }], 'browser')

describe('board ops', () => {
  it('moves nodes, rounds, and refuses nodes that are not on the board', async () => {
    let c = await ok(empty(), [{ op: 'move', node: 'exp:exp-a', x: 10.6, y: -3.2 }])
    expect(c.board.layout['exp:exp-a']).toEqual({ x: 11, y: -3 })
    await bad(c, [{ op: 'move', node: 'exp:nope', x: 1, y: 1 }])
    c = await ok(c, [{ op: 'hide-experiment', experimentId: 'exp-a' }])
    await bad(c, [{ op: 'move', node: 'exp:exp-a', x: 1, y: 1 }])
  })

  it('hides and shows experiments and cleans layout and edges', async () => {
    let c = await ok(empty(), [
      addCard(),
      { op: 'move', node: 'exp:exp-a', x: 1, y: 2 },
      { op: 'add-edge', edge: { id: 'e1', source: 'exp:exp-a', target: 'card:c1', sourceHandle: null, targetHandle: null, label: '' } },
    ])
    c = await ok(c, [{ op: 'hide-experiment', experimentId: 'exp-a' }])
    expect(c.board.hidden).toEqual(['exp-a'])
    expect(c.board.layout).toEqual({})
    expect(c.board.edges).toEqual([])
    c = await ok(c, [{ op: 'show-experiment', experimentId: 'exp-a' }])
    expect(c.board.hidden).toEqual([])
    await bad(c, [{ op: 'hide-experiment', experimentId: 'unknown' }])
    await bad(c, [{ op: 'show-experiment', experimentId: 'unknown' }])
  })

  it('adds, edits and deletes stickies', async () => {
    let c = await ok(empty(), [{ op: 'add-sticky', id: 's1', text: 'hi', tint: 'blue' }, { op: 'move', node: 'sticky:s1', x: 5, y: 5 }])
    await bad(c, [{ op: 'add-sticky', id: 's1', text: 'again', tint: 'blue' }])
    await bad(c, [{ op: 'add-sticky', id: 'Bad Id', text: 'x', tint: 'blue' }])
    c = await ok(c, [{ op: 'edit-sticky', id: 's1', text: 'new', tint: 'pink' }])
    expect(c.board.stickies[0]).toEqual({ id: 's1', text: 'new', tint: 'pink' })
    await bad(c, [{ op: 'edit-sticky', id: 'zzz', text: 'x' }])
    c = await ok(c, [{ op: 'delete-sticky', id: 's1' }])
    expect(c.board.stickies).toEqual([])
    expect(c.board.layout).toEqual({})
    await bad(c, [{ op: 'delete-sticky', id: 's1' }])
  })

  it('adds, labels and deletes edges', async () => {
    const edge = { id: 'xy-edge__exp:exp-a-card:c1', source: 'exp:exp-a', target: 'card:c1', sourceHandle: null, targetHandle: null, label: '' }
    let c = await ok(empty(), [addCard(), { op: 'add-edge', edge }])
    await bad(c, [{ op: 'add-edge', edge }])
    await bad(c, [{ op: 'add-edge', edge: { ...edge, id: 'other', target: 'card:missing' } }])
    c = await ok(c, [{ op: 'label-edge', id: edge.id, label: 'because' }])
    expect(c.board.edges[0].label).toBe('because')
    c = await ok(c, [{ op: 'delete-edge', id: edge.id }])
    expect(c.board.edges).toEqual([])
    await bad(c, [{ op: 'delete-edge', id: edge.id }])
    await bad(c, [{ op: 'label-edge', id: edge.id, label: 'x' }])
  })

  it('adds lanes with the right rules', async () => {
    const c = await ok(empty(), [{ op: 'add-lane', lane: { id: 'new-lane', label: 'New', summary: 's' } }])
    await bad(c, [{ op: 'add-lane', lane: { id: 'new-lane', label: 'Again', summary: '' } }])
    await bad(c, [{ op: 'add-lane', lane: { id: 'bilayer-sweep', label: 'Clash', summary: '' } }])
    await bad(c, [{ op: 'add-lane', lane: { id: 'other', label: 'Clash', summary: '' } }])
    const r = parseOps([{ op: 'add-lane', lane: { id: 'x', label: '', summary: '' } }])
    expect(r.ok).toBe(false)
    expect(parseOps([{ op: 'add-lane', lane: { id: 'x', label: 'L', summary: 'y'.repeat(301) } }]).ok).toBe(false)
    await ok(c, [addCard('c2'), { op: 'edit-card', id: 'c2', fields: { lane: 'new-lane' } }])
  })

  it('resets the board but keeps cards and lanes', async () => {
    let c = await ok(empty(), [
      addCard(),
      { op: 'add-lane', lane: { id: 'new-lane', label: 'New', summary: '' } },
      { op: 'add-sticky', id: 's1', text: 'x', tint: 'grey' },
      { op: 'hide-experiment', experimentId: 'exp-a' },
      { op: 'move', node: 'card:c1', x: 1, y: 1 },
    ])
    c = await ok(c, [{ op: 'reset-board' }])
    expect(c.board).toEqual({ ...emptyBoard(), lanes: [{ id: 'new-lane', label: 'New', summary: '' }] })
    expect(c.cards).toHaveLength(1)
  })
})

describe('cards', () => {
  it('creates a card with defaults', async () => {
    const c = await ok(empty(), [{ op: 'add-card', card: { id: 'c1', title: 'T', lane: 'bilayer-sweep' } }], 'agent', '2026-11-23T09:00:00.000Z')
    expect(c.cards[0]).toEqual({
      id: 'c1', title: 'T', lane: 'bilayer-sweep', status: 'idea', question: '', dataset: '', model: '', spec: null, approval: null, runs: [], log: [],
      created: '2026-11-23T09:00:00.000Z', updated: '2026-11-23T09:00:00.000Z',
    })
  })

  it('refuses bad cards', async () => {
    const c = await ok(empty(), [addCard()])
    await bad(c, [addCard()])
    await bad(c, [{ op: 'add-card', card: { id: 'c2', title: 'T', lane: 'nowhere' } }])
    await bad(c, [{ op: 'add-card', card: { id: 'c2', title: '', lane: 'bilayer-sweep' } }])
    await bad(c, [{ op: 'add-card', card: { id: 'c2', title: 'x'.repeat(121), lane: 'bilayer-sweep' } }])
    await bad(c, [{ op: 'add-card', card: { id: 'Bad Id', title: 'T', lane: 'bilayer-sweep' } }])
  })

  it('edits only the allowed fields and bumps updated', async () => {
    let c = await ok(empty(), [addCard()], 'agent', '2026-11-23T09:00:00.000Z')
    c = await ok(c, [{ op: 'edit-card', id: 'c1', fields: { title: 'New', question: 'Why?' } }], 'browser', '2026-11-23T10:00:00.000Z')
    expect(c.cards[0]).toMatchObject({ title: 'New', question: 'Why?', updated: '2026-11-23T10:00:00.000Z', created: '2026-11-23T09:00:00.000Z' })
    expect(parseOps([{ op: 'edit-card', id: 'c1', fields: { status: 'pass' } }]).ok).toBe(false)
    await bad(c, [{ op: 'edit-card', id: 'zzz', fields: { title: 'x' } }])
  })

  it('log appends with the actor name', async () => {
    let c = await ok(empty(), [addCard()])
    c = await ok(c, [{ op: 'log', id: 'c1', text: 'from agent' }], 'agent')
    c = await ok(c, [{ op: 'log', id: 'c1', text: 'from browser' }], 'browser')
    expect(c.cards[0].log.map((l) => l.by)).toEqual(['agent', 'author'])
    await bad(c, [{ op: 'log', id: 'c1', text: '' }])
    await bad(c, [{ op: 'log', id: 'c1', text: 'x'.repeat(2001) }])
  })
})

describe('actor rules', () => {
  it('refuses approve and revoke for the agent', async () => {
    const c = await proposed()
    const hash = await specHash(spec())
    expect(await bad(c, [{ op: 'approve', id: 'c1', spec_hash: hash }], 'agent')).toMatchObject({ code: 'forbidden' })
    expect(await bad(c, [{ op: 'revoke', id: 'c1' }], 'agent')).toMatchObject({ code: 'forbidden' })
  })

  it('refuses set-spec, set-status and link-run for the browser', async () => {
    const c = await approved()
    const run = await runFor(spec())
    expect(await bad(c, [{ op: 'set-spec', id: 'c1', spec: spec() }], 'browser')).toMatchObject({ code: 'forbidden' })
    expect(await bad(c, [{ op: 'set-status', id: 'c1', status: 'killed' }], 'browser')).toMatchObject({ code: 'forbidden' })
    expect(await bad(c, [{ op: 'link-run', id: 'c1', run }], 'browser')).toMatchObject({ code: 'forbidden' })
  })
})

describe('spec and approval', () => {
  it('set-spec proposes and clears approval', async () => {
    const c = await proposed()
    expect(c.cards[0]).toMatchObject({ status: 'proposed', approval: null, spec: spec() })
  })

  it('approve binds to the spec hash', async () => {
    const c = await proposed()
    const hash = await specHash(spec())
    const stale = await bad(c, [{ op: 'approve', id: 'c1', spec_hash: 'f'.repeat(64) }], 'browser')
    expect(stale.code).toBe('conflict')
    const a = await ok(c, [{ op: 'approve', id: 'c1', spec_hash: hash }], 'browser', '2026-11-23T12:00:00.000Z')
    expect(a.cards[0]).toMatchObject({ status: 'approved', approval: { at: '2026-11-23T12:00:00.000Z', by: 'author', via: 'board-button', spec_hash: hash } })
    expect((await bad(a, [{ op: 'approve', id: 'c1', spec_hash: hash }], 'browser')).code).toBe('conflict')
    expect((await bad(empty(), [{ op: 'approve', id: 'c1', spec_hash: hash }], 'browser')).code).toBe('invalid')
  })

  it('a spec change voids the approval', async () => {
    const c = await ok(await approved(), [{ op: 'set-spec', id: 'c1', spec: spec({ seeds: [9] }) }])
    expect(c.cards[0]).toMatchObject({ status: 'proposed', approval: null })
    const old = await specHash(spec())
    expect((await bad(c, [{ op: 'approve', id: 'c1', spec_hash: old }], 'browser')).code).toBe('conflict')
  })

  it('revoke needs an approved card', async () => {
    const c = await ok(await approved(), [{ op: 'revoke', id: 'c1' }], 'browser')
    expect(c.cards[0]).toMatchObject({ status: 'proposed', approval: null })
    expect((await bad(c, [{ op: 'revoke', id: 'c1' }], 'browser')).code).toBe('conflict')
  })

  it('refuses set-spec on a running card', async () => {
    const a = await approved()
    const c = await ok(a, [{ op: 'link-run', id: 'c1', run: await runFor(spec(), { finished: null, outcome: 'running' }) }])
    expect(c.cards[0].status).toBe('running')
    await bad(c, [{ op: 'set-spec', id: 'c1', spec: spec({ seeds: [4] }) }])
  })

  it.each([
    ['repo', { repo: '' }],
    ['args', { args: [1] as unknown as string[] }],
    ['empty seeds', { seeds: [] }],
    ['duplicate seeds', { seeds: [1, 1] }],
    ['negative seed', { seeds: [-1] }],
    ['fractional seed', { seeds: [1.5] }],
    ['timeout zero', { timeout_s: 0 }],
    ['timeout too long', { timeout_s: 86401 }],
    ['negative cost', { cost_estimate_usd: -1 }],
    ['infinite cost', { cost_estimate_usd: Infinity }],
    ['bad sha', { protocol_sha: 'XYZ' }],
    ['empty kill rule', { kill_rule: '' }],
  ])('refuses a spec with a bad %s', async (_name, over) => {
    const c = await ok(empty(), [addCard()])
    await bad(c, [{ op: 'set-spec', id: 'c1', spec: spec(over) }])
    expect(parseOps([{ op: 'set-spec', id: 'c1', spec: spec(over) }]).ok).toBe(false)
  })

  it('refuses a spec with an extra key', () => {
    expect(parseOps([{ op: 'set-spec', id: 'c1', spec: { ...spec(), extra: 1 } }]).ok).toBe(false)
  })
})

describe('log entries for approvals', () => {
  it('approve, revoke and a voiding set-spec each add one entry', async () => {
    const hash = await specHash(spec())
    const a = await approved()
    expect(a.cards[0].log).toMatchObject([{ by: 'author', text: `Approved the spec ${hash.slice(0, 12)}.` }])
    const r = await ok(a, [{ op: 'revoke', id: 'c1' }], 'browser')
    expect(r.cards[0].log.map((e) => [e.by, e.text])).toEqual([
      ['author', `Approved the spec ${hash.slice(0, 12)}.`],
      ['author', 'Withdrew the approval.'],
    ])
    const v = await ok(a, [{ op: 'set-spec', id: 'c1', spec: spec({ seeds: [9] }) }])
    expect(v.cards[0].log.at(-1)).toMatchObject({ by: 'agent', text: `New spec: the approval of ${hash.slice(0, 12)} no longer applies.` })
    const p = await ok(await proposed(), [{ op: 'set-spec', id: 'c1', spec: spec({ seeds: [9] }) }])
    expect(p.cards[0].log).toEqual([])
  })
})

describe('integrity', () => {
  const errorsOf = async (mutate: (c: Canvas) => void, from = approved) => {
    const c = structuredClone(await from())
    mutate(c)
    return integrityErrors(c)
  }

  it('accepts the ordinary flows', async () => {
    expect(await integrityErrors(await approved())).toEqual([])
    const open = await ok(await approved(), [{ op: 'link-run', id: 'c1', run: await runFor(spec()) }])
    expect(await integrityErrors(open)).toEqual([])
    const running = await ok(await approved(), [{ op: 'link-run', id: 'c1', run: await runFor(spec(), { finished: null, outcome: 'running' }) }])
    expect(await integrityErrors(running)).toEqual([])
    expect(await integrityErrors(await ok(open, [{ op: 'set-status', id: 'c1', status: 'pass' }]))).toEqual([])
  })

  it('refuses an approval that does not match a hand-edited spec', async () => {
    const e = await errorsOf((c) => void (plannedCard(c).spec!.seeds = [99]))
    expect(e.join()).toContain('cards/c1')
    expect(e.join()).toContain('approval does not match')
  })

  it('refuses an approval without a spec, and a status that its facts do not support', async () => {
    expect(await errorsOf((c) => void (plannedCard(c).spec = null))).not.toEqual([])
    expect(await errorsOf((c) => void (plannedCard(c).approval = null))).toHaveLength(1)
    expect(await errorsOf((c) => void (c.cards[0].status = 'idea'))).not.toEqual([])
    expect(await errorsOf((c) => void (c.cards[0].status = 'running'))).not.toEqual([])
    expect(await errorsOf((c) => void (c.cards[0].status = 'pass'))).not.toEqual([])
    expect(await errorsOf((c) => void (c.cards[0].status = 'open'))).not.toEqual([])
    expect(await errorsOf((c) => void (c.cards[0].status = 'killed'))).toEqual([])
    expect(await errorsOf((c) => void (c.cards[0].status = 'proposed'))).not.toEqual([])
    expect(await errorsOf((c) => void (c.cards[0].status = 'proposed'), proposed)).toEqual([])
    expect(await errorsOf((c) => void (plannedCard(c).spec = null), proposed)).not.toEqual([])
  })

  it('refuses unfinished runs on a verdict, and duplicate app ids', async () => {
    const withRun = async () => ok(await approved(), [{ op: 'link-run', id: 'c1', run: await runFor(spec()) }])
    expect(await errorsOf((c) => void (plannedCard(c).runs[0].finished = null), withRun)).not.toEqual([])
    expect(await errorsOf((c) => void plannedCard(c).runs.push(structuredClone(plannedCard(c).runs[0])), withRun)).not.toEqual([])
    expect(await errorsOf((c) => void (plannedCard(c).runs = []), withRun)).not.toEqual([])
  })

  it('applyOps refuses a result that breaks a rule', async () => {
    const c = await ok(empty(), [addCard()])
    await bad(c, [{ op: 'set-status', id: 'c1', status: 'not-run' }, { op: 'set-status', id: 'c1', status: 'open' }])
  })
})

describe('runs and status', () => {
  it('link-run needs a matching approval', async () => {
    const run = await runFor(spec())
    const p = await proposed()
    expect((await bad(p, [{ op: 'link-run', id: 'c1', run }])).code).toBe('conflict')
    const a = await approved()
    expect((await bad(a, [{ op: 'link-run', id: 'c1', run: { ...run, spec_hash: 'a'.repeat(64) } }])).code).toBe('conflict')
  })

  it('link-run moves status running then open, and replaces by app_id', async () => {
    let c = await approved()
    c = await ok(c, [{ op: 'link-run', id: 'c1', run: await runFor(spec(), { finished: null, outcome: 'running' }) }])
    expect(c.cards[0].status).toBe('running')
    c = await ok(c, [{ op: 'link-run', id: 'c1', run: await runFor(spec()) }])
    expect(plannedCard(c).runs).toHaveLength(1)
    expect(plannedCard(c).runs[0].outcome).toBe('succeeded')
    expect(c.cards[0].status).toBe('open')
    c = await ok(c, [{ op: 'link-run', id: 'c1', run: await runFor(spec(), { app_id: 'ap-2' }) }])
    expect(plannedCard(c).runs).toHaveLength(2)
  })

  it('link-run goes straight from approved to open with a finished run', async () => {
    const c = await ok(await approved(), [{ op: 'link-run', id: 'c1', run: await runFor(spec()) }])
    expect(c.cards[0].status).toBe('open')
  })

  it.each(['pass', 'fail', 'void', 'killed', 'not-run'] as const)('after the verdict %s a new run needs a new spec and a new approval', async (verdict) => {
    let c = await ok(await approved(), [{ op: 'link-run', id: 'c1', run: await runFor(spec()) }])
    c = await ok(c, [{ op: 'set-status', id: 'c1', status: verdict }])
    const fresh = await runFor(spec(), { app_id: 'ap-3' })
    const r = await bad(c, [{ op: 'link-run', id: 'c1', run: fresh }])
    expect(r.code).toBe('conflict')
    expect(r.errors.join()).toContain('new approval')
    await bad(c, [{ op: 'link-run', id: 'c1', run: await runFor(spec(), { outcome: 'failed' }) }])
    const spec2 = spec({ seeds: [5] })
    let again = await ok(c, [{ op: 'set-spec', id: 'c1', spec: spec2 }])
    again = await ok(again, [{ op: 'approve', id: 'c1', spec_hash: await specHash(spec2) }], 'browser')
    again = await ok(again, [{ op: 'link-run', id: 'c1', run: await runFor(spec2, { app_id: 'ap-4' }) }])
    expect(again.cards[0].status).toBe('open')
  })

  it('an open card takes a new run, and a run may be updated while it is running or open', async () => {
    let c = await ok(await approved(), [{ op: 'link-run', id: 'c1', run: await runFor(spec()) }])
    c = await ok(c, [{ op: 'link-run', id: 'c1', run: await runFor(spec(), { app_id: 'ap-2', finished: null, outcome: 'running' }) }])
    expect(c.cards[0].status).toBe('running')
    c = await ok(c, [{ op: 'link-run', id: 'c1', run: await runFor(spec(), { app_id: 'ap-2' }) }])
    expect(c.cards[0].status).toBe('open')
    c = await ok(c, [{ op: 'link-run', id: 'c1', run: await runFor(spec(), { metrics: { auroc: 0.7 } }) }])
    expect(plannedCard(c).runs[0].metrics).toEqual({ auroc: 0.7 })
  })

  it('link-run recomputes the spec hash from the card', async () => {
    const a = await approved()
    const forged = structuredClone(a)
    plannedCard(forged).spec = spec({ seeds: [77] })
    expect((await bad(forged, [{ op: 'link-run', id: 'c1', run: await runFor(spec()) }])).code).toBe('conflict')
    expect((await bad(forged, [{ op: 'link-run', id: 'c1', run: await runFor(spec({ seeds: [77] })) }])).code).toBe('conflict')
  })

  it('revoke is refused once a run is linked', async () => {
    const c = await ok(await approved(), [{ op: 'link-run', id: 'c1', run: await runFor(spec()) }])
    expect((await bad(c, [{ op: 'revoke', id: 'c1' }], 'browser')).code).toBe('conflict')
  })

  it('refuses finished and outcome that disagree', async () => {
    const run = await runFor(spec(), { finished: null, outcome: 'succeeded' })
    expect(parseOps([{ op: 'link-run', id: 'c1', run }]).ok).toBe(false)
    expect(parseOps([{ op: 'link-run', id: 'c1', run: { ...run, finished: 'x', outcome: 'running' } }]).ok).toBe(false)
  })

  it('set-status rules', async () => {
    let c = await approved()
    for (const s of ['open', 'pass', 'fail', 'void'] as const) await bad(c, [{ op: 'set-status', id: 'c1', status: s }])
    expect(parseOps([{ op: 'set-status', id: 'c1', status: 'approved' }]).ok).toBe(false)
    expect(parseOps([{ op: 'set-status', id: 'c1', status: 'running' }]).ok).toBe(false)
    c = await ok(c, [{ op: 'link-run', id: 'c1', run: await runFor(spec(), { finished: null, outcome: 'running' }) }])
    await bad(c, [{ op: 'set-status', id: 'c1', status: 'pass' }])
    expect((await ok(c, [{ op: 'set-status', id: 'c1', status: 'killed' }])).cards[0].status).toBe('killed')
    const done = await ok(c, [{ op: 'link-run', id: 'c1', run: await runFor(spec()) }])
    for (const s of ['open', 'pass', 'fail', 'void'] as const) expect((await ok(done, [{ op: 'set-status', id: 'c1', status: s }])).cards[0].status).toBe(s)
    expect((await ok(await ok(empty(), [addCard()]), [{ op: 'set-status', id: 'c1', status: 'not-run' }])).cards[0].status).toBe('not-run')
  })
})

describe('batches', () => {
  it('are all-or-nothing and list every error', async () => {
    const c = await ok(empty(), [addCard()])
    const r = await bad(c, [{ op: 'add-sticky', id: 's1', text: 'ok', tint: 'blue' }, { op: 'delete-sticky', id: 'zz' }, { op: 'edit-card', id: 'zz', fields: {} }])
    expect(r.errors).toHaveLength(2)
    expect(r.errors[0]).toContain('ops[1]')
    expect(r.errors[1]).toContain('ops[2]')
    expect(c.board.stickies).toEqual([])
  })

  it('does not change the input canvas', async () => {
    const c = empty()
    const before = await canvasRev(c)
    await ok(c, [addCard()])
    expect(await canvasRev(c)).toBe(before)
  })

  it('rev changes with content and ignores card order', async () => {
    const a = await ok(empty(), [addCard('a'), addCard('b')])
    const b: Canvas = { ...a, cards: [...a.cards].reverse() }
    expect(await canvasRev(a)).toBe(await canvasRev(b))
    expect(await canvasRev(a)).not.toBe(await canvasRev(empty()))
  })
})

describe('parseOps', () => {
  it('rejects unknown ops, bad shapes and empty batches', () => {
    expect(parseOps('x').ok).toBe(false)
    expect(parseOps([]).ok).toBe(false)
    expect(parseOps([{ op: 'nope' }]).ok).toBe(false)
    expect(parseOps([{ op: 'move', node: 'exp:a', x: '1', y: 2 }]).ok).toBe(false)
    expect(parseOps([{ op: 'move', node: 'exp:a', x: 1, y: 2, extra: true }]).ok).toBe(false)
    expect(parseOps([{ op: 'move', node: 'exp:a', x: 1 }]).ok).toBe(false)
    expect(parseOps([{ op: 'toString' }]).ok).toBe(false)
    expect(parseOps([{ op: 'move', node: 'exp:a', x: 1, y: 2 }]).ok).toBe(true)
  })
})

describe('schemaErrors', () => {
  const base = async () => ok(empty(), [addCard()])
  const check = schemaErrors

  it('accepts a good canvas', async () => expect(check(await base())).toEqual([]))

  it('finds broken references', async () => {
    const c = await base()
    expect(check({ ...c, board: { ...c.board, hidden: ['not-an-experiment'] } })).toEqual([])
    expect(check({ ...c, board: { ...c.board, layout: { 'card:zzz': { x: 1, y: 2 } } } })).not.toEqual([])
    expect(check({ ...c, board: { ...c.board, layout: { 'card:c1': { x: 1.5, y: 2 } } } })).not.toEqual([])
    expect(check({ ...c, cards: [{ ...c.cards[0], lane: 'ghost' }] })).toEqual([])
    expect(check({ ...c, cards: [{ ...c.cards[0], id: 'Bad Id' }] })).not.toEqual([])
    expect(check({ ...c, cards: [c.cards[0], c.cards[0]] })).not.toEqual([])
    const edge = { id: 'e', source: 'card:c1', target: 'card:ghost', sourceHandle: null, targetHandle: null, label: '' }
    expect(check({ ...c, board: { ...c.board, edges: [edge] } })).not.toEqual([])
    expect(check({ board: {}, cards: [] })).not.toEqual([])
    expect(check(null)).not.toEqual([])
  })
})

describe('privacy rules', () => {
  const withLog = (text: string): Canvas => ({
    board: emptyBoard(),
    cards: [{ ...({ id: 'c1', title: 'T', lane: 'bilayer-sweep', status: 'idea', question: '', dataset: '', model: '', spec: null, approval: null, runs: [], log: [{ at: 'x', by: 'agent', text }], created: 'x', updated: 'x' } as const) }],
  })
  const refused = [
    'aaaaaaaa_s001', 'abcdefgh_s002_t003', 'aaaabcde', 's001_2020_01_02', 'recording.edf', 'raw.fif', 'call 123 456 7890', '1234567890',
    'mail me at a@b.co', 'CLINICAL HISTORY: seizures', 'impression : normal', 'Medications:', 'x'.repeat(2001), '3 patients', '1 subject', '4 recordings', 'only 2 sessions here', '4 files',
  ]
  const accepted = [
    'AUROC 0.61 on 120 patients', 'Cohort-A, 5 folds', '5 patients per cell', 'epoch 12 of 30', 'seeds 0 to 4', 'sampled 2.5 patients per hour', 'version 3.1',
    'ratio 0.3 sessions', 'EEG recording at 256 Hz', 'IMPRESSION is a section in clinical reports',
  ]
  const refusedPhrasings = [
    '3 patients', '2 pts', '1 pt', '4 subjects', '2 participants', 'two people', 'one person', 'three individuals', '1 child', '2 children', '3 adults', '4 infants', '2 neonates',
    '3 men', '2 women', '1 male', '2 females', '3 sessions', '4 recordings', '2 cases', '3 controls', '1 file',
    '3 adult patients', '2 control subjects', '4 eligible adult males', 'four patients', 'Three recordings',
    'n = 3', 'n=2', 'N=4', 'N = 1', 'n : 3', 'n= 2', 'N =3',
    'patients: 3', 'patients : 2', 'subjects=4', 'sessions = 1', 'patients (3)', 'files ( 2 )', 'controls(4)',
    '3/50 patients', '2 / 40 subjects', '1/9 eligible sessions', '2 of 40 patients', '3 of 120 control subjects', 'two of 30 recordings',
    '3\u200b patients', '3 pat\u200bients', '\uff13 patients', 'n\uff1d3', 'CLINICAL  HISTORY: x', 'clinical\nhistory: x', 'REASON   FOR   STUDY :', 'Description\tof the record:',
  ]
  const acceptedPhrasings = ['AUROC 0.61 on 120 patients', 'Cohort-A, 5 folds', '3 seeds', 'two-stage pipeline', 'seed 3 of 5', '0 patients', 'n = 0', 'N=25', 'patients: 12', '12 of 40 patients', '5/50 patients', 'five patients']
  it.each(refusedPhrasings)('refuses the phrasing %j', (text) => expect(privacyErrors(withLog(text))).not.toEqual([]))
  it.each(acceptedPhrasings)('accepts the phrasing %j', (text) => expect(privacyErrors(withLog(text))).toEqual([]))

  const run = (metrics: Record<string, number>): Canvas => {
    const c = withLog('x')
    plannedCard(c).runs = [{ sha: 'a', app_id: 'a', spec_hash: 'a', started: 'x', finished: null, outcome: 'running', results_path: 'r.json', metrics, counts: {} }]
    return c
  }
  it.each(['n', 'N_pos', 'nPos', 'ntest', 'NTrain', 'num_files', 'numPatients', 'count', 'support', 'supportPts', 'pts', 'n.subjects', 'n-sessions', 'n pos', 'male_count', 'nVal'])('refuses the metric key %j', (key) =>
    expect(privacyErrors(run({ [key]: 120 }))).not.toEqual([]),
  )
  it.each(['auroc', 'f1_macro', 'sensitivity_at_90', 'accuracy', 'learning.rate', 'loss-val'])('accepts the metric key %j', (key) => expect(privacyErrors(run({ [key]: 0.5 }))).toEqual([]))

  it.each(refused)('refuses %j', async (text) => {
    const errors = privacyErrors(withLog(text))
    expect(errors.length).toBeGreaterThan(0)
    for (const e of errors) expect(e).not.toContain(text.slice(0, 20))
  })
  it.each(accepted)('accepts %j', (text) => expect(privacyErrors(withLog(text))).toEqual([]))

  it('scans sticky text, edge labels and lane text through ops', async () => {
    await bad(empty(), [{ op: 'add-sticky', id: 's1', text: 'subject abcdefgh_s001', tint: 'blue' }])
    await bad(empty(), [{ op: 'add-lane', lane: { id: 'l1', label: 'x@y.org', summary: '' } }])
    const c = await ok(empty(), [addCard()])
    await bad(c, [{ op: 'add-edge', edge: { id: 'e', source: 'card:c1', target: 'card:c1', sourceHandle: null, targetHandle: null, label: '3 patients' } }])
    await bad(c, [{ op: 'edit-card', id: 'c1', fields: { question: 'x.edf' } }])
  })

  it('checks run counts, metrics and results_path', async () => {
    const a = await approved()
    const link = (over: object) => runFor(spec(), over).then((run) => [{ op: 'link-run', id: 'c1', run }] as Op[])
    await ok(a, await link({}))
    expect(await bad(a, await link({ counts: { n_pos: 4 } }))).toMatchObject({ code: 'invalid' })
    await ok(a, await link({ counts: { n_pos: 5 } }))
    await bad(a, await link({ counts: { n_pos: 5.5 } }))
    await bad(a, await link({ metrics: { auroc: Number.NaN } }))
    await bad(a, await link({ metrics: { n_patients: 120 } }))
    await bad(a, await link({ metrics: { num_files: 20 } }))
    await ok(a, await link({ metrics: { auroc: 0.7, f1_macro: 0.5, sensitivity_at_90: 0.4 } }))
    for (const p of ['/etc/passwd', '../x.json', 'a/../b.json', 'has space.json', 'a?b']) await bad(a, await link({ results_path: p }))
    await ok(a, await link({ results_path: 'results/a-b_c.v1/run.json' }))
  })

  it('names the place and the rule without repeating the text', async () => {
    const r = await bad(empty(), [{ op: 'add-sticky', id: 's1', text: 'secret abcdefgh_s001', tint: 'blue' }])
    expect(r.errors.join()).toContain('board.stickies')
    expect(r.errors.join()).not.toContain('abcdefgh')
  })

  it('refuses refused text hidden in a spec or a run', async () => {
    const c = await ok(empty(), [addCard()])
    await bad(c, [{ op: 'set-spec', id: 'c1', spec: spec({ kill_rule: 'file abcdefgh_s001' }) }])
  })
})

describe('external evidence', () => {
  const record = (card = external): Op => ({ op: 'record-external', card })
  const id = external.id

  it('records once, preserves notes on replay and refuses differing evidence or a colliding id', async () => {
    expect(projectOp(empty(), record(), 'now')).toEqual(empty())
    const first = await ok(empty(), [record(), addCard()])
    const later = await ok(first, [{ op: 'log', id, text: 'Reviewed.' }], 'browser', '2026-11-26')
    const replay = record({ ...external, question: '', evidence: { ...external.evidence, metrics: { auc: 0.88, recall: 0.75 } } })
    expect(await ok(later, [replay], 'agent', '2026-12-01')).toEqual(later)
    for (const card of [{ ...external, summary: 'Changed' }, { ...external, id: 'exp-a' }, { ...external, id: 'c1' }])
      expect((await bad(later, [record(card)])).code).toBe('conflict')
    expect((await bad(empty(), [record()], 'browser')).code).toBe('forbidden')
    expect(await bad(empty(), [record({ ...external, lane: 'unknown' })])).toMatchObject({ code: 'invalid' })
    expect((await bad(first, [{ op: 'log', id, text: 'Atomic note' }, record({ ...external, status: 'fail' })])).code).toBe('conflict')
    expect(first.cards[0].log).toEqual([])
  })

  it('allows moves, edges and logs but refuses all six lifecycle and editing operations', async () => {
    const c = await ok(empty(), [record()])
    const edge = { id: 'edge', source: 'exp:exp-a', target: 'card:' + id, label: '', sourceHandle: null, targetHandle: null }
    await ok(c, [{ op: 'move', node: 'card:' + id, x: 1, y: 2 }, { op: 'add-edge', edge }, { op: 'delete-edge', id: 'edge' }], 'browser')
    const ops: Op[] = [{ op: 'edit-card', id, fields: { lane: 'other' } }, { op: 'set-spec', id, spec: spec() },
      { op: 'link-run', id, run: await runFor(spec()) }, { op: 'set-status', id, status: 'open' }]
    for (const op of ops) expect((await bad(c, [op])).code).toBe('conflict')
    for (const op of [{ op: 'approve', id, spec_hash: await specHash(spec()) }, { op: 'revoke', id }] as const) {
      expect((await bad(c, [op], 'browser')).code).toBe('conflict')
      expect((await bad(c, [op], 'agent')).code).toBe('forbidden')
    }
  })

  it('rejects hybrid cards, invalid dates, unsafe paths and malformed measurements', async () => {
    const c = await ok(empty(), [addCard()])
    for (const extra of [{ kind: 'planned' }, { summary: '' }, { completedOn: external.completedOn }, { evidence: external.evidence }])
      expect(schemaErrors({ ...c, cards: [{ ...c.cards[0], ...extra }] })).not.toEqual([])
    for (const extra of [{ spec: null }, { approval: null }, { runs: [] }])
      expect(schemaErrors({ ...c, cards: [{ ...recorded(), ...extra }] })).not.toEqual([])
    const evidence = (over: object) => ({ evidence: { ...external.evidence, ...over } })
    for (const over of [{ completedOn: '2026-02-31' }, { completedOn: 'yesterday' }, { status: 'not-run' }, { summary: '' },
      evidence({ repo: '../external' }), evidence({ repo: 'x'.repeat(129) }), evidence({ sha: 'unknown' }),
      evidence({ results_path: '/results' }), evidence({ metrics: { auc: Infinity } }), evidence({ counts: { n: 5.5 } }), evidence({ extra: true })])
      expect(parseOps([record({ ...external, ...over } as RecordExternalInput)]).ok).toBe(false)
    for (const field of ['id', 'title']) await bad(empty(), [record({ ...external, [field]: '' })])
  })

  it('enforces the same aggregate privacy rules on external measurements, metadata and notes', async () => {
    for (const field of ['title', 'summary', 'question', 'dataset', 'model']) {
      const failure = await bad(empty(), [record({ ...external, [field]: '3 patients' })])
      expect(failure.errors.join(' ')).not.toContain('3 patients')
    }
    for (const over of [{ repo: 'aaaaaaaa_s001' }, { results_path: 'results/raw.edf' }, { metrics: { nPatients: 200 } }, { counts: { folds: 4 } }])
      await bad(empty(), [record({ ...external, evidence: { ...external.evidence, ...over } })])
    const c = await ok(empty(), [record({ ...external, evidence: { ...external.evidence, sha: null } })])
    await bad(c, [{ op: 'log', id, text: '3 participants' }])
  })
})
