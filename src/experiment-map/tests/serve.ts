import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { Readable } from 'node:stream'
import { boardToken, handleBoardApi, resetBoardHub } from '../server/hub.ts'

export interface Board {
  port: number
  token: string
  url: string
  close: () => Promise<void>
}

function toRequest(req: http.IncomingMessage, signal: AbortSignal): Request {
  const headers = new Headers()
  for (const [name, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) for (const v of value) headers.append(name, v)
    else if (value !== undefined) headers.set(name, value)
  }
  const init: RequestInit & { duplex?: 'half' } = { method: req.method, headers, signal }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    init.body = Readable.toWeb(req) as ReadableStream
    init.duplex = 'half'
  }
  return new Request(`http://${req.headers.host ?? 'localhost'}${req.url}`, init)
}

async function respond(res: http.ServerResponse, response: Response) {
  res.writeHead(response.status, Object.fromEntries(response.headers))
  if (!response.body) return res.end()
  const reader = response.body.getReader()
  res.on('close', () => void reader.cancel().catch(() => {}))
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    res.write(value)
  }
  res.end()
}

export async function startBoard(dir: string): Promise<Board> {
  const saved = process.env.MANUSCRIPT_ROOT
  process.env.MANUSCRIPT_ROOT = dir
  await resetBoardHub()
  const server = http.createServer((req, res) => {
    const abort = new AbortController()
    res.on('close', () => abort.abort())
    handleBoardApi(toRequest(req, abort.signal))
      .then((response) => respond(res, response))
      .catch(() => {
        if (!res.headersSent) res.writeHead(500)
        res.end()
      })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  process.env.PORT = String(port)
  return {
    port,
    token: boardToken(),
    url: `http://127.0.0.1:${port}`,
    close: async () => {
      server.closeAllConnections()
      await resetBoardHub()
      await new Promise((resolve) => server.close(resolve))
      if (saved === undefined) delete process.env.MANUSCRIPT_ROOT
      else process.env.MANUSCRIPT_ROOT = saved
      delete process.env.PORT
    },
  }
}
