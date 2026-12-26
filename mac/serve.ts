import { closeExperimentMaps } from '../src/experiment-map/server/store.ts'
import fs from 'node:fs'
import { adoptSignerFd } from '../src/lib/browser/signer-client.ts'
import http from 'node:http'
import { createRequire } from 'node:module'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { ensureBuild, forgetBuild, nextBuild, type BuildReason } from './freshness.ts'
import { portInUse } from './port.ts'
import { envWithWritableTmpDir } from '../src/lib/tmp-dir.ts'

type Failure = 'port-in-use' | 'build-failed' | 'server-crashed' | 'bad-config'
type LauncherEvent =
  | { type: 'building'; reason: BuildReason }
  | { type: 'ready'; url: string }
  | { type: 'failed'; failure: Failure; message: string; log: string }

type RequestHandler = (request: http.IncomingMessage, response: http.ServerResponse) => Promise<void>
type NextApp = { prepare(): Promise<void>; getRequestHandler(): RequestHandler }
type CreateNextApp = (options: { dev: boolean; dir: string; hostname: string; port: number }) => NextApp

const EVENTS_FD = 3
const LOG_TAIL = 6000

function endGroup(): never {
  closeExperimentMaps()
  try { process.kill(-process.pid, 'SIGTERM') } catch { /* not a group leader, so only this process ends */ }
  process.exit(0)
}

function emit(event: LauncherEvent): void {
  try { fs.writeSync(EVENTS_FD, `${JSON.stringify(event)}\n`) } catch { endGroup() }
}

function fail(failure: Failure, message: string, log = ''): never {
  emit({ type: 'failed', failure, message, log })
  endGroup()
}

function parseConfig(argv: string[]): { appDir: string; port: number } | string {
  let values: { 'app-dir'?: string; port?: string }
  try {
    values = parseArgs({ args: argv, options: { 'app-dir': { type: 'string' }, port: { type: 'string' } } }).values
  } catch (error) { return (error as Error).message }
  const appDir = values['app-dir']
  const port = Number(values.port)
  if (!appDir || !path.isAbsolute(appDir)) return 'The launcher needs --app-dir with the absolute path of the manuscript folder.'
  if (!fs.existsSync(path.join(appDir, 'package.json'))) return `${appDir} is not the manuscript folder: it has no package.json.`
  if (!fs.existsSync(path.join(appDir, 'node_modules', 'next'))) return `${appDir} has no node_modules/next. Run npm ci in it.`
  if (!Number.isInteger(port) || port < 1 || port > 65535) return `--port must be a port number, not ${values.port ?? 'nothing'}.`
  return { appDir, port }
}

// Node sets SO_REUSEADDR, so on macOS a bind to 127.0.0.1 succeeds beside a server on every address, such as `next dev` without -H; a connect finds that server.
async function listen(server: http.Server, port: number): Promise<'listening' | 'in-use' | Error> {
  if (await portInUse(port)) return 'in-use'
  const error = await new Promise<NodeJS.ErrnoException | null>((resolve) => {
    server.once('error', resolve)
    server.listen(port, '127.0.0.1', () => resolve(null))
  })
  return error === null ? 'listening' : error.code === 'EADDRINUSE' ? 'in-use' : error
}

async function main(): Promise<void> {
  process.stdin.on('end', endGroup).on('error', endGroup).resume()
  process.once('SIGTERM', () => { closeExperimentMaps(); process.exit(143) })
  const fd = process.env.MANUSCRIPT_SIGNER_FD
  delete process.env.MANUSCRIPT_SIGNER_FD
  if (process.env.MANUSCRIPT_DESKTOP_SIGNER === '1' || fd !== undefined) {
    if (fd !== '4' || process.env.MANUSCRIPT_DESKTOP_SIGNER !== '1') fail('bad-config', 'The desktop browser signer is missing.')
    try { await adoptSignerFd(4).ready() } catch { fail('bad-config', 'The desktop browser signer is unavailable or incompatible.') }
  }
  const config = parseConfig(process.argv.slice(2))
  if (typeof config === 'string') fail('bad-config', config)
  const { appDir, port } = config
  let serving = false
  // As under `next start`, an error after start-up is logged and the server keeps serving.
  process.on('uncaughtException', (error) => {
    if (!serving) fail('server-crashed', `Manuscript's server stopped: ${error.message}`, error.stack ?? '')
    console.error('uncaughtException:', error)
  })

  const url = `http://127.0.0.1:${port}`
  process.chdir(appDir)
  const { TMPDIR } = await envWithWritableTmpDir()
  if (TMPDIR) process.env.TMPDIR = TMPDIR
  Object.assign(process.env, { NODE_ENV: 'production', MANUSCRIPT_APP_PROCESS: String(process.pid), PORT: String(port), __NEXT_PRIVATE_ORIGIN: url })

  const handler = Promise.withResolvers<RequestHandler>()
  const server = http.createServer(async (request, response) => {
    const handle = await handler.promise
    try {
      await handle(request, response)
    } catch (error) {
      console.error(`Failed to handle request for ${request.url}`, error)
      if (!response.headersSent) response.statusCode = 500
      response.end('Internal Server Error')
    }
  })
  const listening = await listen(server, port)
  if (listening === 'in-use') fail('port-in-use', `Port ${port} is in use on 127.0.0.1 or ::1. Another Manuscript, or npm run dev, may hold it.`)
  if (listening instanceof Error) fail('server-crashed', `Manuscript could not listen on port ${port}: ${listening.message}`)

  let tail = ''
  const build = async () => {
    const outcome = await ensureBuild(appDir, (reason) => {
      emit({ type: 'building', reason })
      return nextBuild(appDir, (chunk, stream) => {
        process[stream].write(chunk)
        tail = (tail + chunk.toString()).slice(-LOG_TAIL)
      })
    })
    if (outcome === 'failed') fail('build-failed', 'Manuscript could not build the new code.', tail.length < LOG_TAIL ? tail : tail.slice(tail.indexOf('\n') + 1))
    return outcome
  }
  const createNextApp = createRequire(path.join(appDir, 'package.json'))('next') as CreateNextApp
  const start = async () => {
    const app = createNextApp({ dev: false, dir: appDir, hostname: '127.0.0.1', port })
    await app.prepare()
    return app
  }

  const outcome = await build()
  let app = await start().catch((error: Error) => error)
  // The stamp vouches for the inputs, not for the files in .next, so a stamped build that Next cannot start is built once more.
  if (app instanceof Error && outcome === 'fresh') {
    console.error('Next could not start the build on disk, so Manuscript builds it again:', app)
    forgetBuild(appDir)
    await build()
    app = await start().catch((error: Error) => error)
  }
  if (app instanceof Error) fail('build-failed', `Manuscript could not start its build: ${app.message}`, app.stack ?? '')
  handler.resolve(app.getRequestHandler())
  serving = true
  emit({ type: 'ready', url })
}

void main().catch((error: Error) => fail('server-crashed', `Manuscript's server could not start: ${error.message}`, error.stack ?? ''))
