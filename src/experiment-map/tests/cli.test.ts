import { cardText, setCardText, testMap } from './helpers.ts'
import { external } from '../canvas/test-helpers.ts'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { specHash } from '../canvas/model.ts'
import { cli, removeDir, runFor, spec, tempWorkspace } from './helpers.ts'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

const EXP = 'alumina-barrier-baseline'
let dir: string
beforeEach(() => {
  dir = tempWorkspace()
})
afterEach(() => {
  vi.unstubAllEnvs()
  removeDir(dir)
})

const card = (id = 'c1') => cli(dir, 'add-card', '--id', id, '--title', 'A card', '--lane', 'bilayer-sweep')
const readCard = (id = 'c1') => JSON.parse(cardText(dir, id))

async function approve(id = 'c1') {
  const hash = await specHash(spec())
  const r = await testMap(dir).commit([{ op: 'approve', id, spec_hash: hash }], 'browser')
  expect(r.ok).toBe(true)
}

describe('board CLI', () => {
  it('prints nothing on stderr when a command works', async () => {
    const r = await cli(dir, 'get')
    expect(r).toMatchObject({ code: 0, err: '' })
  })

  it('creates the canvas on first use and add-card works with --after', async () => {
    const r = await cli(dir, 'add-card', '--id', 'c1', '--title', 'A card', '--lane', 'bilayer-sweep', '--question', 'Why?', '--after', `exp:${EXP}`)
    expect(r).toMatchObject({ code: 0 })
    expect(readCard()).toMatchObject({ id: 'c1', status: 'idea', question: 'Why?' })
    const board = (await testMap(dir).read()).board
    expect(board.edges).toHaveLength(1)
    expect(board.edges[0]).toMatchObject({ source: `exp:${EXP}`, target: 'card:c1' })
    expect(fs.existsSync(path.join(dir, '.lock'))).toBe(false)
  })

  it('--after with a node that is not on the board fails and writes nothing', async () => {
    const r = await cli(dir, 'add-card', '--id', 'c1', '--title', 'T', '--lane', 'bilayer-sweep', '--after', 'card:ghost')
    expect(r.code).toBe(1)
    expect((await testMap(dir).read()).cards).toEqual([])
  })

  it('edit-card, get and --json', async () => {
    await card()
    expect((await cli(dir, 'edit-card', 'c1', '--title', 'Renamed', '--model', 'LoRA')).code).toBe(0)
    const got = await cli(dir, 'get', '--card', 'c1', '--json')
    expect(JSON.parse(got.out)).toMatchObject({ title: 'Renamed', model: 'LoRA' })
    const all = JSON.parse((await cli(dir, 'get', '--json')).out)
    expect(all.cards).toHaveLength(1)
    expect(all.seq).toBe(0)
    expect(all.rev).toMatch(/^[0-9a-f]{64}$/)
    expect((await cli(dir, 'get')).out).toContain('c1')
    expect((await cli(dir, 'get', '--card', 'nope')).code).toBe(1)
  })

  it('set-spec with --json and --file, then link-run before approval exits 3', async () => {
    await card()
    const file = path.join(dir, 'spec.json')
    fs.writeFileSync(file, JSON.stringify(spec()))
    expect((await cli(dir, 'set-spec', 'c1', '--file', file)).code).toBe(0)
    expect(readCard()).toMatchObject({ status: 'proposed', approval: null })
    expect((await cli(dir, 'set-spec', 'c1', '--json', JSON.stringify(spec({ seeds: [7] })))).code).toBe(0)
    const run = await runFor(spec({ seeds: [7] }))
    const early = await cli(dir, 'link-run', 'c1', '--json', JSON.stringify(run))
    expect(early.code).toBe(3)
    expect(early.err).not.toBe('')
    expect(readCard().runs).toEqual([])
  })

  it('link-run after approval, then set-status rules', async () => {
    await card()
    await cli(dir, 'set-spec', 'c1', '--json', JSON.stringify(spec()))
    expect((await cli(dir, 'set-status', 'c1', 'pass')).code).toBe(1)
    await approve()
    expect((await cli(dir, 'approve', 'c1')).code).toBe(2)
    const running = await runFor(spec(), { finished: null, outcome: 'running' })
    expect((await cli(dir, 'link-run', 'c1', '--json', JSON.stringify(running))).code).toBe(0)
    expect(readCard().status).toBe('running')
    expect((await cli(dir, 'set-status', 'c1', 'pass')).code).toBe(1)
    const done = await runFor(spec())
    const file = path.join(dir, 'run.json')
    fs.writeFileSync(file, JSON.stringify(done))
    expect((await cli(dir, 'link-run', 'c1', '--file', file, '--as-json')).code).toBe(0)
    expect(readCard().status).toBe('open')
    expect((await cli(dir, 'set-status', 'c1', 'pass')).code).toBe(0)
    expect(readCard().status).toBe('pass')
    expect((await cli(dir, 'set-status', 'c1', 'approved')).code).toBe(1)
    expect((await cli(dir, 'set-status', 'c1', 'killed')).code).toBe(0)
  })

  it('add-note makes a log entry with --card and a sticky without', async () => {
    await card()
    expect((await cli(dir, 'add-note', 'AUROC 0.61 on 120 patients', '--card', 'c1')).code).toBe(0)
    expect(readCard().log).toMatchObject([{ by: 'agent', text: 'AUROC 0.61 on 120 patients' }])
    expect((await cli(dir, 'add-note', 'a loose thought')).code).toBe(0)
    const board = (await testMap(dir).read()).board
    expect(board.stickies).toHaveLength(1)
    expect(board.stickies[0]).toMatchObject({ text: 'a loose thought', tint: 'yellow' })
    expect(board.stickies[0].id).toMatch(/^n-[0-9a-f]{8}$/)
    expect((await cli(dir, 'add-note', 'has 3 patients')).code).toBe(1)
  })

  it('add-lane then a card in it', async () => {
    expect((await cli(dir, 'add-lane', '--id', 'new-lane', '--label', 'New lane', '--summary', 'About it')).code).toBe(0)
    expect((await cli(dir, 'add-lane', '--id', 'new-lane', '--label', 'Again')).code).toBe(1)
    expect((await cli(dir, 'add-lane', '--id', 'bilayer-sweep', '--label', 'Clash')).code).toBe(1)
    expect((await cli(dir, 'add-card', '--id', 'c2', '--title', 'T', '--lane', 'new-lane')).code).toBe(0)
  })

  it('check passes on a good canvas and exits 1 on a hand-broken file', async () => {
    await card()
    expect(await cli(dir, 'check')).toMatchObject({ code: 0, out: 'canvas ok\n' })
    const good = cardText(dir, 'c1')
    setCardText(dir, 'c1', good.replace('"lane": "bilayer-sweep"', '"lane": "invalid lane!"'))
    const schema = await cli(dir, 'check')
    expect(schema.code).toBe(1)
    expect(schema.err).toContain('lane')
    setCardText(dir, 'c1', good.replace('"question": ""', '"question": "see abcdefgh_s001"'))
    const privacy = await cli(dir, 'check')
    expect(privacy.code).toBe(1)
    expect(privacy.err).not.toContain('abcdefgh')
    setCardText(dir, 'c1', '{ not json')
    expect((await cli(dir, 'check')).code).toBe(1)
  })

  it('usage errors exit 2', async () => {
    expect((await cli(dir)).code).toBe(2)
    expect((await cli(dir, 'nonsense')).code).toBe(2)
    expect((await cli(dir, 'add-card', '--id', 'c1')).code).toBe(2)
    expect((await cli(dir, 'add-card', '--bogus', 'x')).code).toBe(2)
    expect((await cli(dir, 'set-spec', 'c1')).code).toBe(2)
    expect((await cli(dir, 'set-spec', 'c1', '--json', '{bad')).code).toBe(2)
    expect((await cli(dir, 'edit-card', 'c1')).code).toBe(2)
    expect((await cli(dir, 'set-status', 'c1')).code).toBe(2)
  })
})

it('imports external evidence from a file, links it and replays the JSON input', async () => {
  const file = path.join(dir, 'audit.json')
  fs.writeFileSync(file, JSON.stringify(external))
  const first = await cli(dir, 'record-external', '--file', file, '--after', 'exp:' + EXP, '--as-json')
  expect(first.code).toBe(0)
  expect(JSON.parse(first.out)).toMatchObject({ kind: 'recorded', ...external })
  const replay = await cli(dir, 'record-external', '--json', JSON.stringify(external), '--after', 'exp:' + EXP, '--as-json')
  expect(JSON.parse(replay.out)).toEqual(JSON.parse(first.out))
  const read = await cli(dir, 'get', '--card', external.id)
  expect(read.out).toContain('Recorded externally')
  expect(read.out).toContain(external.evidence.results_path)
  expect(read.out).not.toContain('approval:')
  expect((await cli(dir, 'record-external', '--json', JSON.stringify({ ...external, status: 'fail' }))).code).toBe(3)
  expect(JSON.parse((await cli(dir, 'get', '--json')).out).board.edges[0]).toMatchObject({ target: 'card:' + external.id })
})
