import { LIVE_EVENTS, LIVE_PATH, PAGE_POST_PATH, type LiveReady, type PageMessage } from './page-protocol.ts'

type LiveEvent = (typeof LIVE_EVENTS)[keyof typeof LIVE_EVENTS]
type Listener = (data: unknown) => void

let source: EventSource | null = null
let refs = 0
let conn: string | null = null
let firstBoot: string | null = null
let tokenOverride: string | null = null
const listeners = new Map<LiveEvent, Set<Listener>>()
const upListeners = new Set<() => void>()
const downListeners = new Set<() => void>()

export function setBoardToken(token: string | null) {
  tokenOverride = token
}

export function readBoardToken(): string | null {
  return tokenOverride || document.querySelector<HTMLMetaElement>('meta[name="board-token"]')?.content || null
}

function emit(event: LiveEvent, raw: string) {
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    return
  }
  listeners.get(event)?.forEach((fn) => fn(data))
}

function open() {
  const es = new EventSource(LIVE_PATH)
  es.addEventListener(LIVE_EVENTS.ready, (e) => {
    let ready: LiveReady
    try {
      ready = JSON.parse((e as MessageEvent<string>).data) as LiveReady
    } catch {
      return
    }
    // a new boot id means the server restarted, so the board token on this page is dead
    if (firstBoot !== null && ready.boot !== firstBoot) {
      location.reload()
      return
    }
    firstBoot = ready.boot
    conn = ready.conn
    upListeners.forEach((fn) => fn())
  })
  for (const name of [LIVE_EVENTS.update, LIVE_EVENTS.chapterUpdate, LIVE_EVENTS.call]) {
    es.addEventListener(name, (e) => emit(name, (e as MessageEvent<string>).data))
  }
  es.addEventListener('error', () => {
    conn = null
    downListeners.forEach((fn) => fn())
  })
  return es
}

export function connectLive(): () => void {
  refs += 1
  source ??= open()
  let released = false
  return () => {
    if (released) return
    released = true
    refs -= 1
    if (refs > 0) return
    source?.close()
    source = null
    conn = null
  }
}

function add<T>(set: Set<T>, item: T) {
  set.add(item)
  return () => void set.delete(item)
}

export function on(event: LiveEvent, fn: Listener): () => void {
  let set = listeners.get(event)
  if (!set) listeners.set(event, (set = new Set()))
  return add(set, fn)
}

export function onUp(fn: () => void): () => void {
  if (conn !== null) fn()
  return add(upListeners, fn)
}

export const onDown = (fn: () => void) => add(downListeners, fn)

export function currentConn(): string | null {
  return conn
}

export async function post(message: PageMessage): Promise<void> {
  const token = readBoardToken()
  if (!token) return
  try {
    await fetch(PAGE_POST_PATH, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Board-Token': token },
      body: JSON.stringify(message),
    })
  } catch {
    // the stream error handler reports a lost server
  }
}
