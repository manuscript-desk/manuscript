import { external } from '../canvas/test-helpers.ts'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyBoard, specHash } from '../canvas/model.ts'
import type { Op } from '../canvas/types.ts'
import { CanvasError, closeExperimentMaps } from '../server/store.ts'
import { cardText, cli, dbFile, removeDir, runFor, setCardText, spec, sql, tempWorkspace, testMap } from './helpers.ts'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

let dir: string
beforeEach(() => {
  dir = tempWorkspace()
})
afterEach(() => removeDir(dir))

const readCard = (id = 'c1') => JSON.parse(cardText(dir, id))
const writeCard = (card: unknown, id = 'c1') => setCardText(dir, id, JSON.stringify(card))

async function approvedCard() {
  expect((await cli(dir, 'add-card', '--id', 'c1', '--title', 'A card', '--lane', 'bilayer-sweep')).code).toBe(0)
  expect((await cli(dir, 'set-spec', 'c1', '--json', JSON.stringify(spec()))).code).toBe(0)
  const r = await testMap(dir).commit([{ op: 'approve', id: 'c1', spec_hash: await specHash(spec()) }], 'browser')
  expect(r.ok).toBe(true)
}

describe('check and the integrity pass', () => {
  it('fails on a hand-edited spec under an approval, naming the card and the rule', async () => {
    await approvedCard()
    expect(await cli(dir, 'check')).toMatchObject({ code: 0 })
    const card = readCard()
    card.spec.seeds = [99]
    writeCard(card)
    const r = await cli(dir, 'check')
    expect(r.code).toBe(1)
    expect(r.err).toContain('cards/c1')
    expect(r.err).toContain('approval does not match')
    expect((await cli(dir, 'get')).code).toBe(1)
  })

  it('fails on a forged approval, and on a status that its facts do not support', async () => {
    expect((await cli(dir, 'add-card', '--id', 'c1', '--title', 'A card', '--lane', 'bilayer-sweep')).code).toBe(0)
    await cli(dir, 'set-spec', 'c1', '--json', JSON.stringify(spec()))
    const card = readCard()
    card.status = 'approved'
    writeCard(card)
    const noApproval = await cli(dir, 'check')
    expect(noApproval.code).toBe(1)
    expect(noApproval.err).toContain('approved card needs an approval')
    card.approval = { at: 'x', by: 'author', via: 'board-button', spec_hash: 'a'.repeat(64) }
    writeCard(card)
    expect((await cli(dir, 'check')).err).toContain('approval does not match')
  })

  it('passes after an ordinary flow, and a card that is running needs an unfinished run', async () => {
    await approvedCard()
    const running = await runFor(spec(), { finished: null, outcome: 'running' })
    expect((await cli(dir, 'link-run', 'c1', '--json', JSON.stringify(running))).code).toBe(0)
    expect(await cli(dir, 'check')).toMatchObject({ code: 0 })
    const card = readCard()
    card.runs[0].finished = '2026-11-23T11:00:00.000Z'
    card.runs[0].outcome = 'succeeded'
    writeCard(card)
    expect((await cli(dir, 'check')).err).toContain('running card needs')
  })
})

describe('link-run after a verdict, through the CLI', () => {
  it('exits 3 for a new run on a finished card, and 0 after a new spec and approval', async () => {
    await approvedCard()
    expect((await cli(dir, 'link-run', 'c1', '--json', JSON.stringify(await runFor(spec())))).code).toBe(0)
    expect((await cli(dir, 'set-status', 'c1', 'pass')).code).toBe(0)
    const again = await cli(dir, 'link-run', 'c1', '--json', JSON.stringify(await runFor(spec(), { app_id: 'ap-2' })))
    expect(again.code).toBe(3)
    expect(again.err).toContain('new approval')
    expect(readCard().runs).toHaveLength(1)
  })
})

describe('output through a pipe', () => {
  it('prints a snapshot over 200 KiB that parses as JSON', async () => {
    const question = 'alpha beta gamma delta '.repeat(80)
    const ops: Op[] = Array.from({ length: 150 }, (_, i) => ({ op: 'add-card', card: { id: `card-${i}`, title: `Card ${i}`, lane: 'bilayer-sweep', question } }))
    expect((await testMap(dir).commit(ops, 'agent')).ok).toBe(true)
    const r = await cli(dir, 'get', '--json')
    expect(r.code).toBe(0)
    expect(r.out.length).toBeGreaterThan(200 * 1024)
    expect(JSON.parse(r.out).cards).toHaveLength(150)
  })

  it('prints a fixed line for an unknown command, without echoing it', async () => {
    const r = await cli(dir, 'secret-token-123')
    expect(r.code).toBe(2)
    expect(r.err.split('\n')[0]).toBe('unknown command')
    expect(r.err).not.toContain('secret-token-123')
  })
})

it('keeps planned card bytes stable and writes recorded measurements in key order', async () => {
  const added = await testMap(dir).commit([{ op: 'add-card', card: { id: 'legacy', title: 'Planned', lane: 'bilayer-sweep' } }], 'agent')
  const before = cardText(dir, 'legacy')
  const created = added.snapshot.cards[0].created
  expect(before).toBe(JSON.stringify({ id: 'legacy', title: 'Planned', lane: 'bilayer-sweep', status: 'idea', question: '', dataset: '', model: '',
    spec: null, approval: null, runs: [], log: [], created, updated: created }, null, 2) + '\n')
  const ops: Op[] = [{ op: 'record-external', card: external }]
  expect((await testMap(dir).commit(ops, 'agent')).ok).toBe(true)
  expect(cardText(dir, 'legacy')).toBe(before)
  const card = readCard(external.id)
  expect(Object.keys(card.evidence.metrics)).toEqual(['auc', 'recall'])
  expect(Object.keys(card.evidence.counts)).toEqual(['folds', 'rows'])
  for (const key of ['spec', 'approval', 'runs']) expect(card).not.toHaveProperty(key)
  const replay = await testMap(dir).commit(ops, 'agent')
  expect(replay.snapshot.cards.find((c) => c.id === external.id)).toEqual(card)
})


function seedLegacy() {
  const folder = path.join(dir, 'manuscript/canvas')
  fs.mkdirSync(path.join(folder, 'cards'), { recursive: true })
  fs.writeFileSync(path.join(folder, 'board.json'), JSON.stringify(emptyBoard()))
  return folder
}

it('migrates a complete legacy board once, with the same revision and unmodified source bytes', async () => {
  const from = tempWorkspace()
  try {
    const src = testMap(from)
    await src.commit([{ op: 'record-external', card: external }], 'agent')
    const files = await src.exportFiles()
    const expected = await src.read()
    const folder = seedLegacy()
    for (const file of files) fs.writeFileSync(path.join(folder, file.path), file.text)
    const [a, b] = await Promise.all([cli(dir, 'get', '--json'), cli(dir, 'get', '--json')])
    for (const r of [a, b]) expect(JSON.parse(r.out)).toEqual(expected)
    for (const file of files) expect(fs.readFileSync(path.join(folder, file.path), 'utf8')).toBe(file.text)
    fs.writeFileSync(path.join(folder, 'board.json'), 'old broken source')
    expect(await testMap(dir).read()).toEqual(expected)
    expect(await testMap(dir).exportFiles()).toEqual(files)
    expect(fs.readFileSync(path.join(dir, '.manuscript/.gitignore'), 'utf8')).toBe('*\n')
    expect((await cli(dir, 'import', folder)).code).toBe(1)
  } finally { removeDir(from) }
})

it.each(['.lock', '.lock.break', '.journal.json', 'bad JSON', 'wrong id', 'symlink', 'partial', 'linked cards', 'special file'])('refuses %s without consuming or rewriting legacy data', async kind => {
  const folder = seedLegacy()
  const file = path.join(folder, 'cards/test.json')
  if (kind.startsWith('.')) fs.writeFileSync(path.join(folder, kind), 'do not touch')
  else if (kind === 'bad JSON') fs.writeFileSync(file, '{sensitive')
  else if (kind === 'wrong id') fs.writeFileSync(file, '{"id":"another"}')
  else if (kind === 'symlink') fs.symlinkSync(path.join(folder, 'board.json'), file)
  else if (kind === 'partial') fs.unlinkSync(path.join(folder, 'board.json'))
  else if (kind === 'special file') fs.mkdirSync(file)
  else { fs.rmdirSync(path.join(folder, 'cards')); fs.symlinkSync(dir, path.join(folder, 'cards')) }
  const before = fs.readdirSync(folder)
  await expect(testMap(dir).read()).rejects.toThrow()
  expect(fs.readdirSync(folder)).toEqual(before)
  expect(fs.existsSync(path.join(dir, '.manuscript/experiment-map-migrated.json'))).toBe(false)
  if (kind.startsWith('.')) expect(fs.readFileSync(path.join(folder, kind), 'utf8')).toBe('do not touch')
})

it('refuses lost storage until explicitly restored, and never imports over an existing board', async () => {
  seedLegacy()
  const map = testMap(dir)
  await map.commit([{ op: 'record-external', card: external }], 'agent')
  const expected = await map.read()
  const folder = path.join(dir, 'export')
  expect((await cli(dir, 'export', folder)).code).toBe(0)
  expect((await cli(dir, 'export', folder)).code).toBe(1)
  closeExperimentMaps()
  fs.unlinkSync(dbFile(dir))
  const missing = await cli(dir, 'get')
  expect(missing).toMatchObject({ code: 1 })
  expect(missing.err).toContain('import <folder>')
  expect((await cli(dir, 'import', folder)).code).toBe(0)
  expect(await testMap(dir).read()).toEqual(expected)
  expect((await cli(dir, 'import', '--empty')).code).toBe(1)
  closeExperimentMaps()
  fs.unlinkSync(dbFile(dir))
  expect((await cli(dir, 'import', '--empty')).code).toBe(0)
  expect((await testMap(dir).read()).cards).toEqual([])
})

it('withholds private, internally inconsistent and valid-looking tampered documents from all readers and writers', async () => {
  const map = testMap(dir)
  await map.commit([{ op: 'record-external', card: external }], 'agent')
  const good = readCard(external.id)
  for (const [card, rule] of [[{ ...good, evidence: { ...good.evidence, counts: { folds: 2 } } }, /minimum cell size/],
    [{ ...good, title: 'Another title' }, /revision/]] as const) {
    writeCard(card, external.id)
    for (const op of [() => map.read(), () => map.exportFiles(), () => map.commit([], 'agent')])
      await expect(op()).rejects.toThrow(rule)
  }
  writeCard(good, external.id)
  expect((await map.read()).cards).toEqual([good])
})

it('stores WAL, refuses newer schema versions and leaves a replay at the same generation', async () => {
  const map = testMap(dir)
  const op: Op = { op: 'record-external', card: external }
  await map.commit([op], 'agent')
  const stamp = await map.stamp()
  expect(stamp.generation).toBe(1)
  await map.commit([op], 'agent')
  expect(await map.stamp()).toEqual(stamp)
  expect(sql(dir, 'PRAGMA journal_mode')).toBe('wal')
  expect(Number(sql(dir, 'PRAGMA application_id'))).toBe(0x4D534350)
  closeExperimentMaps()
  sql(dir, 'PRAGMA user_version=2')
  await expect(testMap(dir).read()).rejects.toThrow(/newer version/)
  expect(sql(dir, 'PRAGMA user_version')).toBe('2')
})

it('notifies local subscribers of restore and commit and stops after unsubscribe', async () => {
  const map = testMap(dir)
  const listener = vi.fn()
  const stop = map.watch(listener)
  await map.restore({ kind: 'empty' })
  await map.commit([{ op: 'record-external', card: external }], 'agent')
  expect(listener).toHaveBeenCalledTimes(2)
  stop()
  await map.commit([{ op: 'log', id: external.id, text: 'After unsubscribe' }], 'agent')
  expect(listener).toHaveBeenCalledTimes(2)
  await expect(map.restore({ kind: 'empty' })).rejects.toBeInstanceOf(CanvasError)
})

it('refuses a retired canvas override in the CLI without creating a database', async () => {
  vi.stubEnv('CANVAS_DIR', path.join(dir, 'old'))
  try {
    expect(await cli(dir, 'get')).toMatchObject({ code: 1, err: expect.stringContaining('CANVAS_DIR is retired') })
    expect(fs.existsSync(dbFile(dir))).toBe(false)
  } finally { vi.unstubAllEnvs() }
})

it('requires explicit recovery when the head disappears but card rows survive', async () => {
  const map = testMap(dir)
  await map.commit([{ op: 'record-external', card: external }], 'agent')
  sql(dir, 'DELETE FROM head')
  await expect(map.read()).rejects.toThrow(/lost its board/)
  expect((await map.restore({ kind: 'empty' })).cards).toEqual([])
})
