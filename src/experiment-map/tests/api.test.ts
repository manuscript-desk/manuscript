import { cardText, setCardText, testMap } from './helpers.ts'
import { external } from '../canvas/test-helpers.ts'
import http from 'node:http'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { specHash } from '../canvas/model.ts'
import type { CanvasSnapshot, Op } from '../canvas/types.ts'
import { cli, connectPage, removeDir, spec, tempWorkspace } from './helpers.ts'
import { startBoard } from './serve.ts'
import type { Board } from './serve.ts'

let board: Board
let port: number
let dir: string
let token: string
const EXP = 'alumina-barrier-baseline'

interface Reply {
  status: number
  body: string
  // The tests read many reply shapes; typing each would repeat the server types.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  json: () => any
}

function request(method: string, url: string, opts: { host?: string; origin?: string | null; type?: string | null; body?: string; token?: string | null; site?: string } = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { host: opts.host ?? `127.0.0.1:${port}` }
    if (opts.origin !== null) headers.origin = opts.origin ?? `http://127.0.0.1:${port}`
    if (opts.token !== null && method === 'POST') headers['x-board-token'] = opts.token ?? token
    if (opts.site) headers['sec-fetch-site'] = opts.site
    if (method === 'POST' && opts.type !== null) headers['content-type'] = opts.type ?? 'application/json'
    const req = http.request({ host: '127.0.0.1', port, path: url, method, headers }, (res) => {
      let body = ''
      res.on('data', (d) => (body += d))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body, json: () => JSON.parse(body) }))
    })
    req.on('error', reject)
    req.end(opts.body)
  })
}

const get = (opts = {}) => request('GET', '/api/canvas', { origin: null, ...opts })
const post = (ops: Op[], opts = {}) => request('POST', '/api/canvas/ops', { body: JSON.stringify({ ops }), ...opts })
const addCard = (id: string): Op => ({ op: 'add-card', card: { id, title: 'Card', lane: 'bilayer-sweep' } })

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

beforeAll(async () => {
  dir = tempWorkspace()
  board = await startBoard(dir)
  port = board.port
  token = board.token
})

afterAll(async () => {
  await board?.close()
  vi.unstubAllEnvs()
  removeDir(dir)
})

describe('canvas API', () => {
  it('serves a snapshot and creates the canvas', async () => {
    const r = await get()
    expect(r.status).toBe(200)
    const snap: CanvasSnapshot = r.json()
    expect(snap.board.version).toBe(1)
    expect(snap.rev).toMatch(/^[0-9a-f]{64}$/)
    expect(snap.seq).toBeGreaterThan(0)
    expect((await testMap(dir).stamp()).rev).toBe(snap.rev)
  })

  it('accepts a POST with a good Origin and persists the move and card', async () => {
    const r = await post([addCard('c1'), { op: 'move', node: 'card:c1', x: 10.4, y: 20 }])
    expect(r.status).toBe(200)
    const snap: CanvasSnapshot = r.json()
    expect(snap.cards.map((c) => c.id)).toContain('c1')
    expect(snap.board.layout['card:c1']).toEqual({ x: 10, y: 20 })
    expect((await testMap(dir).read()).cards).toEqual(snap.cards)
    const localhost = await post([{ op: 'log', id: 'c1', text: 'hello' }], { host: `localhost:${port}`, origin: `http://localhost:${port}` })
    expect(localhost.status).toBe(200)
  })

  it('refuses requests that fail the guards', async () => {
    expect((await post([addCard('c9')], { origin: null })).status).toBe(403)
    expect((await post([addCard('c9')], { host: `evil.example:${port}` })).status).toBe(403)
    expect((await get({ host: `evil.example:${port}` })).status).toBe(403)
    expect((await get({ host: '127.0.0.1:1' })).status).toBe(403)
    expect((await post([addCard('c9')], { origin: 'http://evil.example' })).status).toBe(403)
    expect((await post([addCard('c9')], { origin: `http://127.0.0.1:${port + 1}` })).status).toBe(403)
    expect((await get({ origin: 'http://evil.example' })).status).toBe(403)
    expect((await post([addCard('c9')], { type: 'text/plain' })).status).toBe(403)
    expect((await post([addCard('c9')], { type: null })).status).toBe(403)
    const denied = await post([addCard('c9')], { origin: null })
    expect(denied.body).toBe('')
    const all: CanvasSnapshot = (await get()).json()
    expect(all.cards.map((c) => c.id)).not.toContain('c9')
  })

  it('refuses a POST without the write token, with a wrong token, or from another site', async () => {
    const good = [addCard('c-token')]
    expect((await post(good, { token: null })).status).toBe(403)
    expect((await post(good, { token: 'f'.repeat(64) })).status).toBe(403)
    expect((await post(good, { token: '' })).status).toBe(403)
    expect((await post(good, { token: token.slice(0, 63) })).status).toBe(403)
    expect((await post(good, { site: 'cross-site' })).status).toBe(403)
    expect((await post(good, { site: 'same-site' })).status).toBe(403)
    expect((await post(good, { site: 'none' })).status).toBe(403)
    expect((await get({ site: 'cross-site' })).status).toBe(403)
    expect((await get({ site: 'same-origin' })).status).toBe(200)
    const snap: CanvasSnapshot = (await get()).json()
    expect(snap.cards.map((c) => c.id)).not.toContain('c-token')
    expect((await post(good, { site: 'same-origin' })).status).toBe(200)
  })

  it('keeps the token out of the files and out of the replies', async () => {
    for (const file of await testMap(dir).exportFiles()) expect(file.text).not.toContain(token)
    expect((await get()).body).not.toContain(token)
  })

  it('returns 400 for bad bodies and a bad op, 404 for unknown paths', async () => {
    expect((await request('POST', '/api/canvas/ops', { body: '{nope' })).status).toBe(400)
    expect((await request('POST', '/api/canvas/ops', { body: JSON.stringify({ ops: [{ op: 'bogus' }] }) })).status).toBe(400)
    const r = await post([{ op: 'delete-sticky', id: 'ghost' }])
    expect(r.status).toBe(400)
    expect(r.json()).toMatchObject({ code: 'invalid' })
    expect((await request('GET', '/api/nothing', { origin: null })).status).toBe(404)
    const big = await request('POST', '/api/canvas/ops', { body: JSON.stringify({ ops: [{ op: 'log', id: 'c1', text: 'x'.repeat(1_100_000) }] }) })
    expect(big.status).toBe(400)
  })

  it('refuses agent-only ops from the browser with 403', async () => {
    const r = await post([{ op: 'set-spec', id: 'c1', spec: spec() }])
    expect(r.status).toBe(403)
    expect(r.json()).toMatchObject({ code: 'forbidden' })
  })

  it('refuses private text with 400 and writes nothing', async () => {
    const r = await post([{ op: 'add-sticky', id: 'leak', text: 'file abcdefgh_s001', tint: 'blue' }])
    expect(r.status).toBe(400)
    expect(r.body).not.toContain('abcdefgh')
    const snap: CanvasSnapshot = (await get()).json()
    expect(snap.board.stickies).toEqual([])
  })

  it('approve with a stale hash is 409 with a snapshot; the right hash approves; the CLI set-spec voids it', async () => {
    expect((await cli(dir, 'set-spec', 'c1', '--json', JSON.stringify(spec()))).code).toBe(0)
    const stale = await post([{ op: 'approve', id: 'c1', spec_hash: 'e'.repeat(64) }])
    expect(stale.status).toBe(409)
    const conflict = stale.json()
    expect(conflict.code).toBe('conflict')
    expect(conflict.snapshot.cards.find((c: { id: string }) => c.id === 'c1').status).toBe('proposed')

    const ok = await post([{ op: 'approve', id: 'c1', spec_hash: await specHash(spec()) }])
    expect(ok.status).toBe(200)
    expect(ok.json().cards.find((c: { id: string }) => c.id === 'c1')).toMatchObject({ status: 'approved', approval: { by: 'author', via: 'board-button' } })

    expect((await cli(dir, 'set-spec', 'c1', '--json', JSON.stringify(spec({ seeds: [42] })))).code).toBe(0)
    const after: CanvasSnapshot = (await get()).json()
    expect(after.cards.find((c) => c.id === 'c1')).toMatchObject({ status: 'proposed', approval: null })
    const old = await post([{ op: 'approve', id: 'c1', spec_hash: await specHash(spec()) }])
    expect(old.status).toBe(409)
  })

  it('pushes canvas:update over the event stream when the CLI writes, with a higher seq and no repeats', async () => {
    await new Promise((r) => setTimeout(r, 300))
    const before: CanvasSnapshot = (await get()).json()
    const page = await connectPage(port, token)
    const updates = page.updates as CanvasSnapshot[]
    expect((await cli(dir, 'add-note', 'pushed from the agent')).code).toBe(0)
    const deadline = Date.now() + 5000
    while (updates.length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25))
    await new Promise((r) => setTimeout(r, 300))
    await page.close()
    expect(updates).toHaveLength(1)
    expect(updates[0].seq).toBeGreaterThan(before.seq)
    expect(updates[0].board.stickies.map((s) => s.text)).toContain('pushed from the agent')
    expect(new Set(updates.map((u) => u.rev)).size).toBe(updates.length)
  })

  it('a card from the board can hang off a chapter experiment', async () => {
    const r = await post([
      addCard('c2'),
      { op: 'add-edge', edge: { id: `xy-edge__exp:${EXP}-card:c2`, source: `exp:${EXP}`, target: 'card:c2', sourceHandle: null, targetHandle: null, label: '' } },
    ])
    expect(r.status).toBe(200)
  })

  it('writes log entries for approve, revoke and the spec change that voids an approval', async () => {
    expect((await post([addCard('c-log')])).status).toBe(200)
    expect((await cli(dir, 'set-spec', 'c-log', '--json', JSON.stringify(spec()))).code).toBe(0)
    const hash = await specHash(spec())
    const approved = await post([{ op: 'approve', id: 'c-log', spec_hash: hash }])
    const logOf = (snap: CanvasSnapshot) => snap.cards.find((c) => c.id === 'c-log')!.log
    expect(logOf(approved.json())).toMatchObject([{ by: 'author', text: `Approved the spec ${hash.slice(0, 12)}.` }])
    const revoked = await post([{ op: 'revoke', id: 'c-log' }])
    expect(logOf(revoked.json()).map((e) => [e.by, e.text])).toEqual([
      ['author', `Approved the spec ${hash.slice(0, 12)}.`],
      ['author', 'Withdrew the approval.'],
    ])
    await post([{ op: 'approve', id: 'c-log', spec_hash: hash }])
    expect((await cli(dir, 'set-spec', 'c-log', '--json', JSON.stringify(spec({ seeds: [8] })))).code).toBe(0)
    const last = logOf((await get()).json()).at(-1)
    expect(last).toMatchObject({ by: 'agent', text: `New spec: the approval of ${hash.slice(0, 12)} no longer applies.` })
  })

  it('serves 500 unreadable for a hand-edited spec and a merge conflict, and recovers when the file is restored', async () => {
    expect((await post([addCard('c-forge')])).status).toBe(200)
    await cli(dir, 'set-spec', 'c-forge', '--json', JSON.stringify(spec()))
    expect((await post([{ op: 'approve', id: 'c-forge', spec_hash: await specHash(spec()) }])).status).toBe(200)
    const good = cardText(dir, 'c-forge')

    setCardText(dir, 'c-forge', good.replace('"seeds": [', '"seeds": [\n      99,'))
    const forged = await get()
    expect(forged.status).toBe(500)
    expect(forged.json()).toMatchObject({ code: 'unreadable' })
    expect(forged.json().errors.join()).toContain('c-forge')
    expect((await cli(dir, 'check')).code).toBe(1)

    setCardText(dir, 'c-forge', `<<<<<<< HEAD\n${good}=======\nsecret-clinical-text\n>>>>>>> branch\n`)
    const merge = await get()
    expect(merge.status).toBe(500)
    expect(merge.json()).toEqual({ code: 'unreadable', errors: ['card: not valid JSON'] })
    expect(merge.body).not.toContain('secret-clinical-text')

    setCardText(dir, 'c-forge', good)
    expect((await get()).status).toBe(200)
    expect((await cli(dir, 'check')).code).toBe(0)
  })

  it('keeps seq in step with disk order across parallel reads and writes', async () => {
    const replies = await Promise.all([
      ...Array.from({ length: 10 }, (_, i) => post([{ op: 'add-sticky', id: `q-${i}`, text: `q ${i}`, tint: 'blue' }])),
      ...Array.from({ length: 10 }, () => get()),
      cli(dir, 'add-note', 'seq note'),
    ])
    const snaps = replies.filter((r): r is Awaited<ReturnType<typeof get>> => 'json' in r).map((r) => r.json() as CanvasSnapshot)
    const bySeq = new Map<number, string>()
    for (const snap of snaps) {
      expect(bySeq.get(snap.seq) ?? snap.rev).toBe(snap.rev)
      bySeq.set(snap.seq, snap.rev)
    }
    const final: CanvasSnapshot = (await get()).json()
    expect(Math.max(...bySeq.keys())).toBeLessThanOrEqual(final.seq)
    expect(final.board.stickies.filter((x) => x.id.startsWith('q-'))).toHaveLength(10)
  })
})

it('serves the live chapter under the canvas guards and forbids browser imports', async () => {
  const url = '/api/canvas/chapter'
  const reply = await request('GET', url, { origin: null })
  expect(reply.status).toBe(200)
  expect(reply.json().experiments.some((e: { id: string; lane: string }) => e.id === 'polymer-external-check' && e.lane === 'polymer-caps')).toBe(true)
  expect(reply.json().rev).toMatch(/^[0-9a-f]{64}$/)
  expect((await request('GET', url, { site: 'cross-site' })).status).toBe(403)
  expect((await request('GET', url, { host: 'other.example' })).status).toBe(403)
  expect((await post([{ op: 'record-external', card: external }])).status).toBe(403)
})
