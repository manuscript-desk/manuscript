import { createHash, timingSafeEqual } from 'node:crypto'
import { PAGE_ID_PATTERN } from '../canvas/page-protocol.ts'

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost'])
const JSON_TYPE = /^application\/json\s*(;|$)/i

export const MAX_BODY = 1024 * 1024
export const MAX_PAGE_BODY = 256 * 1024

// Next sets PORT to the port it listens on. When it is unknown the port checks are skipped.
export const listenPort = (): number | null => Number(process.env.PORT) || null

export function hostPasses(headers: Headers, port: number | null): boolean {
  const host = /^([^:@/\s]+)(?::(\d+))?$/.exec(headers.get('host') ?? '')
  if (!host || !LOCAL_HOSTS.has(host[1])) return false
  return host[2] === undefined || port === null || Number(host[2]) === port
}

export function pageGuardPasses(headers: Headers, port: number | null): boolean {
  if (!hostPasses(headers, port)) return false
  if (headers.has('origin')) return false
  for (const name of headers.keys()) if (name.startsWith('sec-fetch-')) return false
  return JSON_TYPE.test(headers.get('content-type') ?? '')
}

export function guardPasses(method: string, headers: Headers, port: number | null): boolean {
  if (!hostPasses(headers, port)) return false
  const origin = headers.get('origin')
  const allowed = port === null ? [] : [`http://127.0.0.1:${port}`, `http://localhost:${port}`]
  if (origin !== null && !allowed.includes(origin)) return false
  if (method === 'POST') {
    if (origin === null) return false
    if (!JSON_TYPE.test(headers.get('content-type') ?? '')) return false
  }
  return true
}

export function crossSite(headers: Headers): boolean {
  const site = headers.get('sec-fetch-site')
  return site !== null && site !== 'same-origin'
}

const sha = (text: string) => createHash('sha256').update(text).digest()

export const tokenMatches = (given: unknown, token: string) => typeof given === 'string' && token !== '' && timingSafeEqual(sha(given), sha(token))

export const tokenPasses = (headers: Headers, token: string) => tokenMatches(headers.get('x-board-token') ?? undefined, token)

export function pageMessage(data: unknown, token: string): { pageId: string; focused: boolean } | null {
  if (typeof data !== 'object' || data === null) return null
  const { pageId, token: given, focused } = data as Record<string, unknown>
  if (typeof pageId !== 'string' || !PAGE_ID_PATTERN.test(pageId) || !tokenMatches(given, token)) return null
  return { pageId, focused: focused === true }
}

export async function readBody(request: Request, max = MAX_BODY): Promise<string | null> {
  if (!request.body) return ''
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size <= max) chunks.push(value)
  }
  return size > max ? null : Buffer.concat(chunks).toString('utf8')
}
