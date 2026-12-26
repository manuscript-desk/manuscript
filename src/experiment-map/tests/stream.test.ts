import { cardText, setCardText, testMap } from './helpers.ts'
import fs from 'node:fs/promises'
import path from 'node:path'
import http from 'node:http'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { removeDir, tempWorkspace } from './helpers.ts'
import { boardHub, tokenForHost } from '../server/hub.ts'
import { startBoard } from './serve.ts'
import type { Board } from './serve.ts'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

let board: Board
let dir: string
const open: http.ClientRequest[] = []

beforeAll(async () => {
  dir = tempWorkspace()
  vi.stubEnv('MANUSCRIPT_ROOT', dir)
  await fs.mkdir(path.join(dir, 'thesis/plans'), { recursive: true })
  board = await startBoard(dir)
})

afterEach(() => {
  for (const r of open.splice(0)) r.destroy()
})

afterAll(async () => {
  await board.close()
  vi.unstubAllEnvs()
  removeDir(dir)
})

interface Reply {
  status: number
  headers: http.IncomingHttpHeaders
  first: string
}

function stream(headers: Record<string, string> = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port: board.port, path: '/api/canvas/events', headers: { host: `127.0.0.1:${board.port}`, ...headers } }, (res) => {
      res.setEncoding('utf8')
      res.once('data', (first: string) => resolve({ status: res.statusCode ?? 0, headers: res.headers, first }))
      res.once('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, first: '' }))
    })
    open.push(req)
    req.on('error', reject)
  })
}

function post(path: string, body: unknown, headers: Record<string, string> = {}): Promise<number> {
  return new Promise((resolve, reject) => {
    const base = { host: `127.0.0.1:${board.port}`, origin: board.url, 'content-type': 'application/json', 'x-board-token': board.token }
    const req = http.request({ host: '127.0.0.1', port: board.port, path, method: 'POST', headers: { ...base, ...headers } }, (res) => {
      res.resume()
      res.on('end', () => resolve(res.statusCode ?? 0))
    })
    req.on('error', reject)
    req.end(JSON.stringify(body))
  })
}

describe('event stream', () => {
  it('sends a ready frame first, with the event headers', async () => {
    const r = await stream()
    expect(r.status).toBe(200)
    expect(r.headers['content-type']).toBe('text/event-stream')
    expect(r.headers['cache-control']).toBe('no-store, no-transform')
    expect(r.headers['x-accel-buffering']).toBe('no')
    const [event, data] = r.first.split('\n')
    expect(event).toBe('event: ready')
    const ready = JSON.parse(data.replace(/^data: /, ''))
    expect(ready.conn).toMatch(/^[0-9a-f]{16}$/)
    expect(ready.boot).toMatch(/^[0-9a-f]{16}$/)
    expect(r.first).not.toContain(board.token)
  })

  it('keeps the same boot value across streams', async () => {
    const boot = async () => JSON.parse((await stream()).first.split('\n')[1].replace(/^data: /, '')).boot
    expect(await boot()).toBe(await boot())
  })

  it('refuses a foreign host, a bad Origin and a cross-site request', async () => {
    expect((await stream({ host: 'evil.example' })).status).toBe(403)
    expect((await stream({ origin: 'http://evil.example' })).status).toBe(403)
    expect((await stream({ 'sec-fetch-site': 'cross-site' })).status).toBe(403)
  })
})

describe('stream cleanup', () => {
  const until = async (done: () => boolean) => {
    for (let i = 0; i < 100 && !done(); i++) await new Promise((r) => setTimeout(r, 20))
    return done()
  }

  it('drops the stream and its page when the client goes away', async () => {
    const hub = boardHub()
    const before = hub.streams.size
    const r = await stream()
    const conn = JSON.parse(r.first.split('\n')[1].replace(/^data: /, '')).conn
    expect(hub.streams.size).toBe(before + 1)
    expect(await post('/api/canvas/page', { conn, event: 'page:hello', data: { pageId: 'gone', token: board.token, focused: true } })).toBe(204)
    expect(hub.pages.has('gone')).toBe(true)
    for (const req of open.splice(0)) req.destroy()
    expect(await until(() => hub.streams.size === before && !hub.pages.has('gone'))).toBe(true)
  })

  it('stops the ping timer when the stream closes', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      const hub = boardHub()
      const { openStream } = await import('../server/hub.ts')
      const abort = new AbortController()
      openStream(hub, abort.signal)
      expect(vi.getTimerCount()).toBe(2)
      abort.abort()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('page token', () => {
  it('is given to a local host and withheld from any other host', () => {
    expect(tokenForHost(new Headers({ host: `127.0.0.1:${board.port}` }))).toBe(board.token)
    expect(tokenForHost(new Headers({ host: `localhost:${board.port}` }))).toBe(board.token)
    expect(tokenForHost(new Headers({ host: `evil.example:${board.port}` }))).toBeNull()
    expect(tokenForHost(new Headers({ host: '127.0.0.1:1' }))).toBeNull()
    expect(tokenForHost(new Headers())).toBeNull()
  })
})

describe('page post', () => {
  const hello = (conn: string) => ({ conn, event: 'page:hello', data: { pageId: 'a', token: board.token, focused: true } })

  it('answers 204 for a message it ignores', async () => {
    expect(await post('/api/canvas/page', hello('unknown'))).toBe(204)
    expect(await post('/api/canvas/page', { nothing: true })).toBe(204)
  })

  it('refuses a missing token, a wrong token, a missing Origin and a bad content type', async () => {
    expect(await post('/api/canvas/page', hello('x'), { 'x-board-token': '' })).toBe(403)
    expect(await post('/api/canvas/page', hello('x'), { 'x-board-token': 'f'.repeat(64) })).toBe(403)
    expect(await post('/api/canvas/page', hello('x'), { origin: '' })).toBe(403)
    expect(await post('/api/canvas/page', hello('x'), { 'content-type': 'text/plain' })).toBe(403)
  })
})

it('announces a saved chapter revision separately; new ops see current lanes and old references remain readable', async () => {
  const file = path.join(dir, 'thesis/plans/chapter-1.tex')
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 8000)
  try {
    const wire = await fetch(board.url + '/api/canvas/events', { signal: controller.signal })
    const reader = wire.body!.getReader()
    const decoder = new TextDecoder()
    let frames = decoder.decode((await reader.read()).value)
    expect(frames).toContain('event: ready')
    const tex = String.raw`\section{Experiment Map}
\subsection{November 2026: Humidity}
\begin{itemize}
\item \textbf{Barrier audit}
\end{itemize}`
    await fs.writeFile(file + '.tmp', tex)
    await fs.rename(file + '.tmp', file)
    while (!/event: chapter:update\ndata: [^\n]+\n\n/.test(frames)) frames += decoder.decode((await reader.read()).value)
    const announced = JSON.parse(frames.match(/event: chapter:update\ndata: ([^\n]+)/)![1])
    const chapter = await (await fetch(board.url + '/api/canvas/chapter')).json()
    expect(announced).toEqual({ rev: chapter.rev })
    expect(chapter.experiments[0].lane).toBe('humidity')
    expect(await post('/api/canvas/ops', { ops: [{ op: 'add-card', card: { id: 'board-audit', title: 'Audit', lane: 'humidity' } },
      { op: 'move', node: 'exp:barrier-audit', x: 10, y: 11 }] })).toBe(200)
    await fs.writeFile(file, tex.replace('Barrier audit', 'New title'))
    const snap = await fetch(board.url + '/api/canvas')
    expect(snap.status).toBe(200)
    expect((await snap.json()).board.layout['exp:barrier-audit']).toEqual({ x: 10, y: 11 })
    expect(await post('/api/canvas/ops', { ops: [{ op: 'move', node: 'exp:barrier-audit', x: 0, y: 0 }] })).toBe(400)
    expect(await post('/api/canvas/ops', { ops: [{ op: 'move', node: 'exp:new-title', x: 0, y: 0 }] })).toBe(200)
    await reader.cancel()
  } finally { clearTimeout(timeout); controller.abort() }
})

it('withholds tampered evidence from snapshots and the stream until the file is restored', async () => {
  const { external } = await import('../canvas/test-helpers.ts')
  const { publish } = await import('../server/hub.ts')
  const hub = boardHub()
  const commit = await testMap(dir).commit( [{ op: 'record-external', card: { ...external, lane: 'humidity' } }], 'agent')
  expect(commit.ok).toBe(true)
  publish(hub)
  await hub.chain
  const saved = cardText(dir, external.id)
  const frames: string[] = []
  const controller = new AbortController()
  const wire = await fetch(board.url + '/api/canvas/events', { signal: controller.signal })
  const reader = wire.body!.getReader()
  const receive = async () => {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      frames.push(new TextDecoder().decode(value))
    }
  }
  const received = receive()
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    const secret = '3 patients'
    setCardText(dir, external.id, saved.replace(external.summary, secret))
    publish(hub)
    await hub.chain
    const blocked = await fetch(board.url + '/api/canvas')
    expect(blocked.status).toBe(500)
    expect(await blocked.text()).not.toContain(secret)
    expect(frames.join('')).toContain('event: ready')
    expect(frames.join('')).not.toContain(secret)
    expect(frames.join('')).not.toContain('event: canvas:update')
  } finally {
    await reader.cancel()
    controller.abort()
    await received
    setCardText(dir, external.id, saved)
    warn.mockRestore()
  }
  expect((await fetch(board.url + '/api/canvas')).status).toBe(200)
})
