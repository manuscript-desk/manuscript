import { loadChapter } from '../chapter/source.ts'
import { parseOps } from '../canvas/model.ts'
import { LIVE_PATH, PAGE_EVENTS, PAGE_POST_PATH, PAGE_TOOLS } from '../canvas/page-protocol.ts'
import type { PageTool } from '../canvas/page-protocol.ts'
import { crossSite, guardPasses, listenPort, MAX_BODY, MAX_PAGE_BODY, pageGuardPasses, pageMessage, readBody, tokenPasses } from './guards.ts'
import { boardHub, currentSnapshot, existingBoardToken, openStream, relay, targetPage, touchPage } from './hub.ts'
import type { Hub } from './hub.ts'
import { CanvasError } from './store.ts'
import { WorkspaceUnavailable } from '../../lib/workspace/index.ts'
import { workspaceUnavailableResponse } from '../../lib/workspace/http.ts'

const OPS_PATH = '/api/canvas/ops'
const SNAPSHOT_PATH = '/api/canvas'
const PAGE_PREFIX = '/api/page/'

function send(status: number, body?: unknown): Response {
  if (body === undefined) return new Response(null, { status })
  return Response.json(body, { status, headers: { 'cache-control': 'no-store' } })
}

const isPageTool = (v: string): v is PageTool => (PAGE_TOOLS as readonly string[]).includes(v)

async function readJson(request: Request, max: number): Promise<{ ok: true; value: unknown } | { ok: false; response: Response }> {
  const text = await readBody(request, max)
  if (text === null) return { ok: false, response: send(400, { code: 'invalid', errors: ['body is larger than 1 MB'] }) }
  try {
    return { ok: true, value: JSON.parse(text) }
  } catch {
    return { ok: false, response: send(400, { code: 'invalid', errors: ['body is not valid JSON'] }) }
  }
}

async function callPage(hub: Hub, request: Request, tool: PageTool, port: number | null): Promise<Response> {
  const text = await readBody(request, MAX_PAGE_BODY)
  if (text === null) return send(400, { error: 'body is larger than 256 KB' })
  let input: unknown
  try {
    input = text === '' ? {} : JSON.parse(text)
  } catch {
    return send(400, { error: 'body is not valid JSON' })
  }
  const page = targetPage(hub)
  if (!page) return send(503, { error: `No board page is open. Open http://127.0.0.1:${port ?? 3000}/experiments in a browser.` })
  const { status, body } = await relay(hub, tool, input, page)
  return send(status, body)
}

async function receivePage(hub: Hub, request: Request): Promise<Response> {
  const parsed = await readJson(request, MAX_BODY)
  if (!parsed.ok || typeof parsed.value !== 'object' || parsed.value === null) return send(204)
  const { conn, event, data } = parsed.value as Record<string, unknown>
  if (typeof conn !== 'string' || !hub.streams.has(conn)) return send(204)
  if (event === PAGE_EVENTS.hello || event === PAGE_EVENTS.focus) {
    const page = pageMessage(data, hub.token)
    if (page) touchPage(hub, page.pageId, conn, event === PAGE_EVENTS.focus || page.focused)
  } else if (event === PAGE_EVENTS.reply && typeof data === 'object' && data !== null) {
    const reply = data as { id?: unknown; ok?: unknown; output?: unknown; error?: unknown }
    const call = typeof reply.id === 'string' ? hub.pending.get(reply.id) : undefined
    if (call && call.conn === conn) {
      if (reply.ok === true) call.settle(200, { output: reply.output })
      else call.settle(502, { error: typeof reply.error === 'string' ? reply.error.slice(0, 2000) : 'The board page refused the call.' })
    }
  }
  return send(204)
}

async function canvasRoute(hub: Hub, request: Request, pathname: string): Promise<Response> {
  const { method } = request
  if (pathname === SNAPSHOT_PATH + '/chapter' && method === 'GET') return send(200, await loadChapter(hub.repoRoot))
  if (pathname === SNAPSHOT_PATH && method === 'GET') return send(200, await currentSnapshot(hub))
  if (pathname === LIVE_PATH && method === 'GET') return openStream(hub, request.signal)
  if (pathname === PAGE_POST_PATH && method === 'POST') {
    return receivePage(hub, request)
  }
  if (pathname === OPS_PATH && method === 'POST') {
    const body = await readJson(request, MAX_BODY)
    if (!body.ok) return body.response
    const ops = parseOps((body.value as { ops?: unknown } | null)?.ops)
    if (!ops.ok) return send(400, { code: 'invalid', errors: ops.errors })
    const result = await hub.map.commit(ops.ops, 'browser')
    if (result.ok) {
      const snapshot = await currentSnapshot(hub)
      return send(200, snapshot)
    }
    if (result.code === 'conflict') return send(409, { code: 'conflict', errors: result.errors, snapshot: await currentSnapshot(hub) })
    return send(result.code === 'forbidden' ? 403 : 400, { code: result.code, errors: result.errors })
  }
  return send(404)
}

export async function handleBoardApi(request: Request): Promise<Response> {
  const { pathname } = new URL(request.url)
  const port = listenPort()
  const page = pathname.startsWith(PAGE_PREFIX)
  const tool = pathname.slice(PAGE_PREFIX.length)
  if (page) {
    if (!pageGuardPasses(request.headers, port)) return send(403)
    if (request.method !== 'POST' || !isPageTool(tool)) return send(404)
  } else if (!guardPasses(request.method, request.headers, port) || crossSite(request.headers)) return send(403)
  const requiresToken = request.method === 'POST' && (pathname === OPS_PATH || pathname === PAGE_POST_PATH)
  if (requiresToken && !request.headers.has('x-board-token')) return send(403)
  let hub: Hub | undefined
  try {
    hub = boardHub()
    if (requiresToken && !tokenPasses(request.headers, hub.token)) return send(403)
    await hub.ready
  } catch (error) {
    if (!hub && requiresToken && !tokenPasses(request.headers, existingBoardToken())) return send(403)
    if (error instanceof WorkspaceUnavailable) return workspaceUnavailableResponse(error, request.method, true)
    return send(500, { code: 'unreadable', errors: ['the canvas could not be read'] })
  }
  try {
    if (page && isPageTool(tool)) return await callPage(hub, request, tool, port)
    return await canvasRoute(hub, request, pathname)
  } catch (e) {
    if (e instanceof WorkspaceUnavailable) return workspaceUnavailableResponse(e, request.method, true)
    console.warn(`canvas: ${(e as Error).message}`)
    if (e instanceof CanvasError) return send(500, { code: 'unreadable', errors: e.errors })
    if (pathname === SNAPSHOT_PATH && request.method === 'GET') return send(500, { code: 'unreadable', errors: ['the canvas could not be read'] })
    return send(500, { code: 'invalid', errors: ['the canvas could not be read or written'] })
  }
}
