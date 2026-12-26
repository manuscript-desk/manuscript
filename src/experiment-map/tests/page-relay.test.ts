import http from 'node:http'
import { spawn } from 'node:child_process'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { APP_ROOT, connectPage, NODE_ARGS, removeDir, tempWorkspace } from './helpers.ts'
import { startBoard } from './serve.ts'
import type { Board } from './serve.ts'
import type { FakePage } from './helpers.ts'

let board: Board
let port: number
let dir: string
let boardToken: string
const open: FakePage[] = []

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- replies are read in many shapes
function post(tool: string, opts: { headers?: Record<string, string>; body?: string } = {}): Promise<{ status: number; json: any }> {
  return new Promise((resolve, reject) => {
    const headers = { host: `127.0.0.1:${port}`, 'content-type': 'application/json', ...opts.headers }
    const req = http.request({ host: '127.0.0.1', port, path: `/api/page/${tool}`, method: 'POST', headers }, (res) => {
      let body = ''
      res.on('data', (d) => (body += d))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, json: body.startsWith('{') ? JSON.parse(body) : null }))
    })
    req.on('error', reject)
    req.end(opts.body ?? '{}')
  })
}

function boardCli(url: string, ...args: string[]): Promise<{ code: number; out: string; err: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn('node', [...NODE_ARGS, ...args], { cwd: APP_ROOT, env: { ...process.env, MANUSCRIPT_ROOT: dir, BOARD_URL: url } })
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (err += d))
    child.on('error', reject)
    child.on('close', (code) => resolve({ code: code ?? -1, out, err }))
  })
}

async function page(id: string, focused: boolean, answer: 'ok' | 'fail' | 'none' | 'wrong-id' = 'ok'): Promise<FakePage> {
  const p = await connectPage(port, boardToken)
  open.push(p)
  p.onCall((call) => {
    if (answer === 'none') return
    if (answer === 'wrong-id') return p.emit('page:reply', { id: 'nope', ok: true, output: {} })
    if (answer === 'fail') return p.emit('page:reply', { id: call.id, ok: false, error: 'boom' })
    p.emit('page:reply', { id: call.id, ok: true, output: { page: id, tool: call.tool, input: call.input, ok: call.tool === 'act' ? false : undefined } })
  })
  p.emit('page:hello', { pageId: id, token: boardToken, focused })
  await new Promise((r) => setTimeout(r, 80))
  return p
}

const url = () => `http://127.0.0.1:${port}`

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

beforeAll(async () => {
  dir = tempWorkspace()
  process.env.PAGE_TIMEOUT_MS = '600'
  board = await startBoard(dir)
  port = board.port
  boardToken = board.token
})

afterEach(async () => {
  await Promise.all(open.splice(0).map((p) => p.close()))
  await new Promise((r) => setTimeout(r, 80))
})

afterAll(async () => {
  await board?.close()
  delete process.env.PAGE_TIMEOUT_MS
  removeDir(dir)
})

describe('page relay', () => {
  it('returns 503 and exits 4 when no page is open', async () => {
    const r = await post('snapshot')
    expect(r.status).toBe(503)
    expect(r.json.error).toBe(`No board page is open. Open http://127.0.0.1:${port}/experiments in a browser.`)
    const c = await boardCli(url(), 'page', 'snapshot')
    expect(c.code).toBe(4)
    expect(c.err).toContain('npm run dev')
  })

  it('exits 4 when the dev server cannot be reached', async () => {
    const c = await boardCli('http://127.0.0.1:1', 'page', 'snapshot')
    expect(c.code).toBe(4)
    expect(c.err).toContain('npm run dev')
  })

  it('round-trips a snapshot through the CLI', async () => {
    const p = await page('a', true)
    const c = await boardCli(url(), 'page', 'snapshot')
    expect(c.code).toBe(0)
    expect(JSON.parse(c.out)).toMatchObject({ page: 'a', tool: 'snapshot' })
    expect(p.calls).toHaveLength(1)
  })

  it('passes query flags and the short act form', async () => {
    const p = await page('a', true)
    const q = await boardCli(url(), 'page', 'query', '--within', 'Filters', '--kind', 'select')
    expect(JSON.parse(q.out).input).toEqual({ within: 'Filters', kind: 'select' })
    await boardCli(url(), 'page', 'act', 'Density', 'setValue', '"compact"', '3', 'text')
    expect(p.calls[1].input).toEqual({ steps: [{ ref: 'Density', action: 'setValue', args: ['compact', 3, 'text'] }] })
  })

  it('exits 1 when act reports ok false', async () => {
    await page('a', true)
    const c = await boardCli(url(), 'page', 'act', '--json', '{"steps":[]}')
    expect(c.code).toBe(1)
    expect(JSON.parse(c.out).ok).toBe(false)
  })

  it('exits 2 on a usage error', async () => {
    expect((await boardCli(url(), 'page', 'act', 'only-ref')).code).toBe(2)
    expect((await boardCli(url(), 'page', 'bogus')).code).toBe(2)
  })

  it('answers 502 when the page replies not ok', async () => {
    await page('a', true, 'fail')
    const r = await post('query')
    expect(r.status).toBe(502)
    expect(r.json.error).toBe('boom')
  })

  it('refuses an Origin header, a Sec-Fetch header and a foreign Host', async () => {
    const p = await page('a', true)
    expect((await post('snapshot', { headers: { origin: url() } })).status).toBe(403)
    expect((await post('snapshot', { headers: { 'sec-fetch-site': 'none' } })).status).toBe(403)
    expect((await post('snapshot', { headers: { host: 'evil.example' } })).status).toBe(403)
    expect((await post('snapshot', { headers: { host: `127.0.0.1:${port + 1}` } })).status).toBe(403)
    expect((await post('snapshot', { headers: { 'content-type': 'text/plain' } })).status).toBe(403)
    expect(p.calls).toHaveLength(0)
  })

  it('refuses a body over 256 KB and bad JSON', async () => {
    const p = await page('a', true)
    expect((await post('snapshot', { body: JSON.stringify({ x: 'a'.repeat(300_000) }) })).status).toBe(400)
    expect((await post('snapshot', { body: '{nope' })).status).toBe(400)
    expect(p.calls).toHaveLength(0)
  })

  it('sends a call only to the page focused last, and falls back when it leaves', async () => {
    const a = await page('a', true)
    const b = await page('b', false)
    expect((await post('snapshot')).json.output.page).toBe('a')
    b.emit('page:focus', { pageId: 'b', token: boardToken })
    await new Promise((r) => setTimeout(r, 80))
    expect((await post('snapshot')).json.output.page).toBe('b')
    expect(a.calls).toHaveLength(1)
    expect(b.calls).toHaveLength(1)
    await b.close()
    await new Promise((r) => setTimeout(r, 80))
    expect((await post('snapshot')).json.output.page).toBe('a')
  })

  it('uses the latest hello when no page was focused', async () => {
    await page('a', false)
    await page('b', false)
    expect((await post('snapshot')).json.output.page).toBe('b')
  })

  it('ignores a reply from the wrong page and a reply with a wrong id', async () => {
    const target = await page('a', true, 'none')
    const other = await page('b', false)
    target.onCall((call) => {
      other.emit('page:reply', { id: call.id, ok: true, output: { page: 'intruder' } })
      target.emit('page:reply', { id: 'unknown', ok: true, output: {} })
    })
    const wrongPage = await post('snapshot')
    expect(wrongPage.status).toBe(504)
    expect(wrongPage.json.error).toBeTruthy()
  })

  it('answers 504 when the page never answers, then accepts a late reply without harm', async () => {
    const p = await page('a', true, 'none')
    const r = await post('snapshot')
    expect(r.status).toBe(504)
    p.emit('page:reply', { id: p.calls[0].id, ok: true, output: {} })
    p.onCall((call) => p.emit('page:reply', { id: call.id, ok: true, output: { page: 'a' } }))
    expect((await post('snapshot')).status).toBe(200)
  })

  it('ignores page messages of the wrong shape and keeps serving', async () => {
    const bad = await connectPage(port, boardToken)
    open.push(bad)
    for (const event of ['page:hello', 'page:focus', 'page:reply']) for (const data of [null, 7, 'x', [], {}, { pageId: null }]) bad.emit(event, data)
    bad.emit('page:hello', { pageId: '../x', token: boardToken, focused: true })
    await new Promise((r) => setTimeout(r, 120))
    expect((await post('snapshot')).status).toBe(503)
    await page('a', true)
    expect((await post('snapshot')).json.output.page).toBe('a')
  })

  it('never relays to a socket that lacks the write token', async () => {
    const real = await page('a', true)
    const intruder = await connectPage(port, boardToken)
    open.push(intruder)
    intruder.onCall((call) => intruder.emit('page:reply', { id: call.id, ok: true, output: { page: 'forged' } }))
    intruder.emit('page:hello', { pageId: 'evil', focused: true })
    intruder.emit('page:focus', { pageId: 'evil', token: 'f'.repeat(64) })
    await new Promise((r) => setTimeout(r, 120))
    expect((await post('snapshot')).json.output.page).toBe('a')
    expect(intruder.calls).toHaveLength(0)
    expect(real.calls).toHaveLength(1)
  })

  it('answers 503 when the page disconnects while waiting', async () => {
    const p = await page('a', true, 'none')
    const waiting = post('act')
    await new Promise((r) => setTimeout(r, 100))
    await p.close()
    expect((await waiting).status).toBe(503)
  })
})
