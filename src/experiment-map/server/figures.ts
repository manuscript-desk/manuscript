import fs from 'node:fs/promises'
import path from 'node:path'
import { crossSite, guardPasses, listenPort } from './guards.ts'

const TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
}

const notFound = () => new Response(null, { status: 404 })

const unsafeSegment = (s: string) => s === '' || s === '.' || s === '..' || s.includes('\0') || s.includes('/') || s.includes('\\') || path.isAbsolute(s)

// A figure SVG is written by the writing agent, so it must never run script on this origin.
export async function serveFigure(request: Request, directory: string | (() => string), segments: string[]): Promise<Response> {
  if (!guardPasses('GET', request.headers, listenPort()) || crossSite(request.headers)) return new Response(null, { status: 403 })
  if (segments.length === 0 || segments.some(unsafeSegment)) return notFound()
  const type = TYPES[path.extname(segments[segments.length - 1]).toLowerCase()]
  if (!type) return notFound()
  const figuresDir = typeof directory === 'string' ? directory : directory()
  try {
    const root = await fs.realpath(figuresDir)
    const file = await fs.realpath(path.join(root, ...segments))
    if (!file.startsWith(root + path.sep)) return notFound()
    const bytes = await fs.readFile(file)
    return new Response(new Uint8Array(bytes), {
      headers: {
        'content-type': type,
        'x-content-type-options': 'nosniff',
        'content-security-policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'",
        'cache-control': 'no-cache',
      },
    })
  } catch {
    return notFound()
  }
}
