import { workspace, type Workspace } from '../../lib/workspace/index.ts'
import { loadChapter, watchChapter } from '../chapter/source.ts'
import { randomBytes } from 'node:crypto'
import { LIVE_EVENTS, PAGE_EVENTS, PAGE_TIMEOUT_MS } from '../canvas/page-protocol.ts'
import type { LiveReady, PageTool } from '../canvas/page-protocol.ts'
import type { CanvasSnapshot } from '../canvas/types.ts'
import { hostPasses, listenPort } from './guards.ts'
import { experimentMap, type ExperimentMap } from './store.ts'

const PUSH_DEBOUNCE_MS = 50
const PING_MS = 15_000

interface Stream {
  conn: string
  send: (event: string, data: unknown) => void
  close: () => void
}

interface Page {
  conn: string
  focusedAt: number
}

interface Pending {
  conn: string
  settle: (status: number, body: unknown) => void
}

export interface Hub {
  workspace: Workspace
  map: ExperimentMap
  token: string
  boot: string
  seq: number
  lastRev: string
  pushedRev: string
  chain: Promise<unknown>
  streams: Map<string, Stream>
  pages: Map<string, Page>
  pending: Map<string, Pending>
  tick: number
  repoRoot: string
  chapterWatcher: (() => void) | null
  chapterTimer?: NodeJS.Timeout
  lastChapterRev: string
  stopWatch: (() => void) | null
  timer: NodeJS.Timeout | undefined
  ready: Promise<void>
}

// Next dev can load this module twice, so the pages and the routes must share one hub.
const KEY = Symbol.for('manuscript.experiment-map')
type Holder = typeof globalThis & { [KEY]?: Hub }

function closeHub(hub: Hub) {
  clearTimeout(hub.timer)
  clearTimeout(hub.chapterTimer)
  hub.chapterWatcher?.()
  hub.chapterWatcher = null
  hub.stopWatch?.()
  hub.stopWatch = null
  for (const call of [...hub.pending.values()]) call.settle(503, { error: 'The board server is closing.' })
  for (const stream of [...hub.streams.values()]) stream.close()
  hub.streams.clear()
  hub.pages.clear()
}

export function boardHub(): Hub {
  const holder = globalThis as Holder
  const ws = workspace()
  const repoRoot = ws.root
  const known = holder[KEY]
  if (known && known.workspace.root === ws.root && known.workspace.dataDir === ws.dataDir && known.workspace.cacheDir === ws.cacheDir) return known
  if (known) closeHub(known)
  const hub: Hub = {
    workspace: ws,
    map: experimentMap(ws),
    token: randomBytes(32).toString('hex'),
    boot: randomBytes(8).toString('hex'),
    seq: 0,
    lastRev: '',
    pushedRev: '',
    chain: Promise.resolve(),
    streams: new Map(),
    pages: new Map(),
    pending: new Map(),
    tick: 0,
    stopWatch: null,
    repoRoot,
    chapterWatcher: null,
    lastChapterRev: '',
    timer: undefined,
    ready: Promise.resolve(),
  }
  holder[KEY] = hub
  hub.ready = hub.map.read().then(async snapshot => {
    if (holder[KEY] !== hub) return
    hub.pushedRev = observe(hub, snapshot).rev
    hub.chapterWatcher = watchChapter(repoRoot, () => {
      clearTimeout(hub.chapterTimer)
      hub.chapterTimer = setTimeout(() => {
        queue(hub, async () => {
          const { rev } = await loadChapter(repoRoot)
          if (holder[KEY] !== hub || hub.lastChapterRev === rev) return
          hub.lastChapterRev = rev
          for (const stream of hub.streams.values()) stream.send(LIVE_EVENTS.chapterUpdate, { rev })
        }).catch(() => console.warn('Chapter update could not be read'))
      }, 100)
    })
    hub.lastChapterRev = await loadChapter(repoRoot).then((c) => c.rev, () => '')
  })
  hub.ready.catch((e: Error) => {
    console.warn(`canvas: ${e.message}`)
    // A hub that never got its watcher is dead, so the next call builds a new one and tries again.
    if (holder[KEY] === hub) {
      delete holder[KEY]
      closeHub(hub)
    }
  })
  return hub
}

export const boardToken = (): string => boardHub().token
export const existingBoardToken = (): string => (globalThis as Holder)[KEY]?.token ?? ''

export const tokenForHost = (headers: Headers): string | null => (hostPasses(headers, listenPort()) ? boardToken() : null)

export async function resetBoardHub(): Promise<void> {
  const holder = globalThis as Holder
  const hub = holder[KEY]
  if (!hub) return
  delete holder[KEY]
  await hub.ready.catch(() => {})
  closeHub(hub)
}

export const queue = <T,>(hub: Hub, fn: () => Promise<T>): Promise<T> => {
  const run = hub.chain.then(fn)
  hub.chain = run.catch(() => {})
  return run
}

const observe = (hub: Hub, snap: CanvasSnapshot): CanvasSnapshot => {
  if (snap.rev !== hub.lastRev) {
    hub.lastRev = snap.rev
    hub.seq += 1
  }
  return { ...snap, seq: hub.seq }
}

export const currentSnapshot = (hub: Hub) => queue(hub, async () => observe(hub, await hub.map.read()))

export function publish(hub: Hub) {
  queue(hub, async () => {
    const snap = observe(hub, await hub.map.read())
    if (snap.rev === hub.pushedRev) return
    hub.pushedRev = snap.rev
    for (const stream of hub.streams.values()) stream.send(LIVE_EVENTS.update, snap)
  }).catch((e: Error) => console.warn(`canvas: ${e.message}`))
}

const encoder = new TextEncoder()

export function openStream(hub: Hub, signal: AbortSignal): Response {
  const conn = randomBytes(8).toString('hex')
  let ping: NodeJS.Timeout | undefined
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined
  let closed = false

  const cleanup = () => {
    if (closed) return
    closed = true
    clearInterval(ping)
    hub.streams.delete(conn)
    if (!hub.streams.size) { hub.stopWatch?.(); hub.stopWatch = null }
    for (const [id, page] of hub.pages) if (page.conn === conn) hub.pages.delete(id)
    for (const call of [...hub.pending.values()]) if (call.conn === conn) call.settle(503, { error: 'The board page closed before it answered.' })
    try {
      controller?.close()
    } catch {
      // The stream was already cancelled.
    }
  }
  const write = (text: string) => {
    if (closed) return
    try {
      controller?.enqueue(encoder.encode(text))
    } catch {
      cleanup()
    }
  }

  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c
      const stream: Stream = { conn, send: (event, data) => write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`), close: cleanup }
      hub.stopWatch ??= hub.map.watch(() => {
        clearTimeout(hub.timer)
        hub.timer = setTimeout(() => publish(hub), PUSH_DEBOUNCE_MS)
      })
      hub.streams.set(conn, stream)
      const ready: LiveReady = { conn, boot: hub.boot }
      stream.send(LIVE_EVENTS.ready, ready)
      ping = setInterval(() => write(': ping\n\n'), PING_MS)
      ping.unref()
      if (signal.aborted) cleanup()
      else signal.addEventListener('abort', cleanup, { once: true })
    },
    cancel: cleanup,
  })
  return new Response(body, {
    headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store, no-transform', 'x-accel-buffering': 'no' },
  })
}

export function touchPage(hub: Hub, pageId: string, conn: string, focused: boolean) {
  const known = hub.pages.get(pageId)
  hub.tick += 1
  hub.pages.set(pageId, { conn, focusedAt: focused ? hub.tick : (known?.focusedAt ?? 0) })
}

export function targetPage(hub: Hub): Page | undefined {
  let best: Page | undefined
  for (const page of hub.pages.values()) if (!best || page.focusedAt >= best.focusedAt) best = page
  return best
}

function timeoutFor(tool: PageTool): number {
  const forced = Number(process.env.PAGE_TIMEOUT_MS)
  return Number.isFinite(forced) && forced > 0 ? forced : PAGE_TIMEOUT_MS[tool]
}

export const relay = (hub: Hub, tool: PageTool, input: unknown, page: Page) =>
  new Promise<{ status: number; body: unknown }>((resolve) => {
    const id = randomBytes(8).toString('hex')
    const timer = setTimeout(() => settle(504, { error: `The board page did not answer ${tool} in time.` }), timeoutFor(tool))
    const settle = (status: number, body: unknown) => {
      clearTimeout(timer)
      hub.pending.delete(id)
      resolve({ status, body })
    }
    hub.pending.set(id, { conn: page.conn, settle })
    const stream = hub.streams.get(page.conn)
    if (stream) stream.send(PAGE_EVENTS.call, { id, tool, input })
    else settle(503, { error: 'The board page closed before it answered.' })
  })

export { handleBoardApi } from './api.ts'
