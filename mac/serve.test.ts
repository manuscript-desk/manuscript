import { contractDigest } from "../src/lib/browser/signer-client"
import { spawn, type ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import net, { type AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { answers } from './port.ts'

const SERVE = path.join(import.meta.dirname, 'serve.ts')
const PROCESS_GROUP = pathToFileURL(path.join(import.meta.dirname, '../src/lib/process-group.ts')).href

// It starts one child in the launcher's group, as the agent CLIs are, and one through spawnGroup, as latexmk is.
const STUB_NEXT = `
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
module.exports = (options) => ({
  async prepare() {
    if (process.env.STUB_PREPARE === 'throw') throw new Error('prepare broke')
    if (process.env.STUB_PREPARE === 'throw-on-broken' && fs.existsSync('.next/broken')) throw new Error('the build on disk is broken')
    if (process.env.STUB_PREPARE === 'throw-later') {
      setTimeout(() => { throw new Error('prepare broke later') })
      await new Promise((resolve) => setTimeout(resolve, 5000))
    }
    const child = spawn('sleep', ['60'], { stdio: 'ignore' })
    fs.writeFileSync(path.join(options.dir, 'child.pid'), String(child.pid))
    const { spawnGroup } = await import(${JSON.stringify(PROCESS_GROUP)})
    const latex = spawnGroup('sleep', ['60'], { cwd: options.dir, env: process.env })
    fs.writeFileSync(path.join(options.dir, 'group.pid'), String(latex.pid))
  },
  getRequestHandler: () => async (request, response) => {
    if (request.url === '/reject') throw new Error('the handler rejected')
    if (request.url === '/throw-later') setTimeout(() => { throw new Error('a timer threw') })
    if (request.url === '/signer') { response.end(JSON.stringify({ adopted: !!globalThis[Symbol.for('manuscript.signer.client')], fd: process.env.MANUSCRIPT_SIGNER_FD })); return }
    if (request.url === '/tmpdir') { response.end(JSON.stringify({ TMPDIR: process.env.TMPDIR })); return }
    const { NODE_ENV, PORT, __NEXT_PRIVATE_ORIGIN, MANUSCRIPT_APP_PROCESS } = process.env
    response.end(JSON.stringify({ url: request.url, options, env: { NODE_ENV, PORT, __NEXT_PRIVATE_ORIGIN, MANUSCRIPT_APP_PROCESS } }))
  },
})
`

// As \`next build\` does, a build replaces what was in .next.
const STUB_BUILD = `
const fs = require('node:fs')
console.log('compiling')
if (process.env.MANUSCRIPT_DESKTOP_SIGNER === '1') {
  let socket = false
  try { socket = fs.fstatSync(4).isSocket() } catch {}
  fs.writeFileSync('signer-build.json', JSON.stringify({ socket, fd: process.env.MANUSCRIPT_SIGNER_FD, desktop: process.env.MANUSCRIPT_DESKTOP_SIGNER }))
}
if (process.env.STUB_BUILD === 'fail') { console.error('Type error: boom'); process.exit(1) }
fs.rmSync('.next', { recursive: true, force: true })
fs.mkdirSync('.next', { recursive: true })
fs.writeFileSync('.next/BUILD_ID', String(Date.now()))
`

type Event = { type: string; reason?: string; url?: string; failure?: string; message?: string; log?: string }

let appDir: string
const launchers: ChildProcess[] = []

beforeEach(() => {
  appDir = fs.mkdtempSync(path.join(os.tmpdir(), 'manuscript-serve-'))
  for (const [file, content] of [
    ['package.json', '{}'],
    ['src/app/page.tsx', 'export default 1'],
    ['node_modules/next/package.json', '{"name":"next","main":"index.js"}'],
    ['node_modules/next/index.js', STUB_NEXT],
    ['node_modules/next/dist/bin/next', STUB_BUILD],
  ]) {
    fs.mkdirSync(path.dirname(path.join(appDir, file)), { recursive: true })
    fs.writeFileSync(path.join(appDir, file), content)
  }
})

afterEach(() => {
  for (const launcher of launchers.splice(0)) {
    try { process.kill(-launcher.pid!, 'SIGKILL') } catch { /* the group has already ended */ }
  }
  for (const pid of children()) if (!gone(pid)) process.kill(pid, 'SIGKILL')
  fs.rmSync(appDir, { recursive: true, force: true })
})

function launch(args: string[], env: Record<string, string> = {}, withSigner = false) {
  const child = spawn(process.execPath, [SERVE, ...args], { detached: true, stdio: withSigner ? ['pipe', 'pipe', 'pipe', 'pipe', 'pipe'] : ['pipe', 'pipe', 'pipe', 'pipe'], env: { ...process.env, ...env } })
  launchers.push(child)
  let stderr = ''
  child.stderr!.on('data', (chunk: Buffer) => { stderr += chunk.toString() })
  const events: Event[] = []
  const waiting: Array<() => void> = []
  let buffer = ''
  child.stdio[3]!.on('data', (chunk: Buffer) => {
    buffer += chunk.toString()
    for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
      events.push(JSON.parse(buffer.slice(0, end)))
      buffer = buffer.slice(end + 1)
    }
    waiting.splice(0).forEach((wake) => wake())
  })
  const exited = new Promise<void>((resolve) => child.on('exit', () => resolve()))
  const eventsUntil = async (type: string) => {
    while (!events.some((event) => event.type === type)) await new Promise<void>((resolve) => waiting.push(resolve))
    return events
  }
  return { child, exited, eventsUntil, events, stderr: () => stderr }
}

const launchApp = (port: number, env?: Record<string, string>) => launch(['--app-dir', appDir, '--port', String(port)], env)

const gone = (pid: number) => { try { process.kill(pid, 0); return false } catch { return true } }

/** The child in the launcher's group and the one in a group of its own, once the stub has started them. */
function children(): number[] {
  return ['child.pid', 'group.pid'].flatMap((file) => fs.existsSync(path.join(appDir, file)) ? [Number(fs.readFileSync(path.join(appDir, file), 'utf8'))] : [])
}

async function eventually(check: () => boolean, ms = 2000) {
  const deadline = Date.now() + ms
  while (!check()) {
    if (Date.now() > deadline) return false
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  return true
}

const within = (promise: Promise<void>, ms: number) => Promise.race([promise.then(() => 'done'), new Promise((resolve) => setTimeout(resolve, ms, 'still running'))])

async function holdPort(host: string, port = 0): Promise<{ port: number; close: () => Promise<void> }> {
  const holder = net.createServer((socket) => socket.end()).listen(port, host)
  await new Promise((resolve) => holder.once('listening', resolve))
  return { port: (holder.address() as AddressInfo).port, close: () => new Promise((resolve) => holder.close(() => resolve())) }
}

async function freePort(): Promise<number> {
  const { port, close } = await holdPort('127.0.0.1')
  await close()
  return port
}

const portTaken = (port: number) => new Promise<boolean>((resolve) => {
  const socket = net.connect(port, '127.0.0.1')
  socket.once('connect', () => { socket.destroy(); resolve(true) })
  socket.once('error', () => resolve(false))
})

describe('mac/serve.ts', () => {
  it('builds a missing build, serves the production app on 127.0.0.1, and ends every process it started when stdin closes', async () => {
    const port = await freePort()
    const url = `http://127.0.0.1:${port}`
    const server = launchApp(port)
    expect(await server.eventsUntil('ready')).toEqual([{ type: 'building', reason: 'no-build' }, { type: 'ready', url }])
    expect(await (await fetch(`${url}/experiments`)).json()).toEqual({
      url: '/experiments',
      options: { dev: false, dir: appDir, hostname: '127.0.0.1', port },
      env: { NODE_ENV: 'production', PORT: String(port), __NEXT_PRIVATE_ORIGIN: url, MANUSCRIPT_APP_PROCESS: String(server.child.pid) },
    })
    expect(children().filter(gone)).toEqual([])

    server.child.stdin!.end()
    await server.exited
    expect(await eventually(() => children().every(gone))).toBe(true)
    expect(await portTaken(port)).toBe(false)
  })

  it('ends a group that spawnGroup started when the launcher alone gets SIGTERM', async () => {
    const server = launchApp(await freePort())
    await server.eventsUntil('ready')
    const [, group] = children()
    process.kill(server.child.pid!, 'SIGTERM')
    await server.exited
    expect(server.child.exitCode).toBe(143)
    expect(await eventually(() => gone(group))).toBe(true)
  })

  it('ends its group when the end of the event pipe closes', async () => {
    const server = launchApp(await freePort())
    server.child.stdio[3]!.destroy()
    expect(await within(server.exited, 4000)).toBe('done')
    expect(fs.existsSync(path.join(appDir, '.next/BUILD_ID'))).toBe(false)
  })

  it('starts without building when the stamp matches the code', async () => {
    const port = await freePort()
    const first = launchApp(port)
    await first.eventsUntil('ready')
    first.child.stdin!.end()
    await first.exited
    const second = launchApp(port)
    expect(await second.eventsUntil('ready')).toEqual([{ type: 'ready', url: `http://127.0.0.1:${port}` }])
    fs.writeFileSync(path.join(appDir, 'src/app/page.tsx'), 'export default 2')
    second.child.stdin!.end()
    await second.exited
    const third = launchApp(port)
    expect((await third.eventsUntil('ready'))[0]).toEqual({ type: 'building', reason: 'inputs-changed' })
  })

  it('builds once more when Next cannot start the stamped build, and serves the new one', async () => {
    const port = await freePort()
    const first = launchApp(port)
    await first.eventsUntil('ready')
    first.child.stdin!.end()
    await first.exited
    fs.writeFileSync(path.join(appDir, '.next/broken'), '')
    const second = launchApp(port, { STUB_PREPARE: 'throw-on-broken' })
    expect(await second.eventsUntil('ready')).toEqual([{ type: 'building', reason: 'no-build' }, { type: 'ready', url: `http://127.0.0.1:${port}` }])
    expect(second.stderr()).toContain('the build on disk is broken')
  })

  it('reports a build that Next cannot start as a failed build, after one build', async () => {
    const server = launchApp(await freePort(), { STUB_PREPARE: 'throw' })
    const events = await server.eventsUntil('failed')
    expect(events.map((event) => event.type)).toEqual(['building', 'failed'])
    expect(events[1]).toMatchObject({ failure: 'build-failed' })
    expect(events[1].message).toContain('prepare broke')
    await server.exited
  })

  it('rebuilds once and reports build-failed when Next cannot start a stamped build or its rebuild', async () => {
    const port = await freePort()
    const first = launchApp(port)
    await first.eventsUntil('ready')
    first.child.stdin!.end()
    await first.exited
    const second = launchApp(port, { STUB_PREPARE: 'throw' })
    const events = await second.eventsUntil('failed')
    expect(events.map((event) => event.type)).toEqual(['building', 'failed'])
    expect(events[1]).toMatchObject({ failure: 'build-failed' })
    expect(events[1].message).toContain('prepare broke')
    await second.exited
  })

  it('reports a failed build with the end of its output', async () => {
    const port = await freePort()
    const server = launchApp(port, { STUB_BUILD: 'fail' })
    const [building, failed] = await server.eventsUntil('failed')
    expect(building).toEqual({ type: 'building', reason: 'no-build' })
    expect(failed).toMatchObject({ type: 'failed', failure: 'build-failed' })
    expect(failed.log).toContain('Type error: boom')
    await server.exited
    expect(await portTaken(port)).toBe(false)
  })

  it('treats a timed-out port probe as not answering and destroys the socket', async () => {
    const fakeSocket = Object.assign(new EventEmitter(), { destroy: vi.fn() })
    const spy = vi.spyOn(net, 'connect').mockReturnValue(fakeSocket as unknown as net.Socket)
    try {
      const result = answers(3000, '127.0.0.1', 50)
      fakeSocket.emit('timeout')
      expect(await result).toBe(false)
      expect(fakeSocket.destroy).toHaveBeenCalledOnce()
    } finally {
      spy.mockRestore()
    }
  })

  it.each(['127.0.0.1', '0.0.0.0', '::'])('reports a port that a server on %s holds, before it builds', async (host) => {
    const holder = await holdPort(host)
    try {
      const server = launchApp(holder.port)
      const events = await server.eventsUntil('failed')
      expect(events).toHaveLength(1)
      expect(events[0]).toMatchObject({ failure: 'port-in-use' })
      expect(events[0].message).toContain(`Port ${holder.port} is in use on 127.0.0.1 or ::1`)
      expect(events[0].message).toContain('npm run dev')
      await server.exited
    } finally {
      await holder.close()
    }
  })

  it('keeps serving after a request handler rejects or a timer throws, and logs both', async () => {
    const port = await freePort()
    const url = `http://127.0.0.1:${port}`
    const server = launchApp(port)
    await server.eventsUntil('ready')
    const rejected = await fetch(`${url}/reject`)
    expect(rejected.status).toBe(500)
    expect(await rejected.text()).toBe('Internal Server Error')
    expect(await (await fetch(`${url}/throw-later`)).json()).toMatchObject({ url: '/throw-later' })
    expect(await eventually(() => server.stderr().includes('a timer threw'))).toBe(true)
    expect(await (await fetch(`${url}/after`)).json()).toMatchObject({ url: '/after' })
    expect(server.stderr()).toContain('the handler rejected')
    expect(server.events.map((event) => event.type)).toEqual(['building', 'ready'])
    expect(server.child.exitCode).toBeNull()
  })

  it('reports an uncaught exception before it is ready as a crash', async () => {
    const port = await freePort()
    const server = launchApp(port, { STUB_PREPARE: 'throw-later' })
    const events = await server.eventsUntil('failed')
    expect(events.at(-1)).toMatchObject({ failure: 'server-crashed' })
    expect(events.at(-1)!.message).toContain('prepare broke later')
    await server.exited
    expect(await portTaken(port)).toBe(false)
  })

  it('repairs a deleted TMPDIR before building and serving, and removes the fallback directory on exit', async () => {
    const vanished = fs.mkdtempSync(path.join(os.tmpdir(), 'manuscript-serve-gone-'))
    fs.rmSync(vanished, { recursive: true, force: true })
    const port = await freePort()
    const server = launchApp(port, { TMPDIR: vanished })
    await server.eventsUntil('ready')
    const reply = await (await fetch(`http://127.0.0.1:${port}/tmpdir`)).json()
    try {
      expect(reply.TMPDIR).toBeTruthy()
      expect(reply.TMPDIR).not.toBe(vanished)
      const stat = fs.statSync(reply.TMPDIR)
      expect(stat.isDirectory()).toBe(true)
      expect(stat.mode & 0o077).toBe(0)
      expect(fs.existsSync(vanished)).toBe(false)
      server.child.stdin!.end()
      await server.exited
      expect(fs.existsSync(reply.TMPDIR)).toBe(false)
    } finally {
      if (reply.TMPDIR && path.basename(reply.TMPDIR).startsWith('manuscript-tmp-')) {
        fs.rmSync(reply.TMPDIR, { recursive: true, force: true })
      }
    }
  })

  it.each([
    ['a relative app folder', () => ['--app-dir', 'manuscript', '--port', '1']],
    ['a folder that is not the app', () => ['--app-dir', os.tmpdir(), '--port', '1']],
    ['no port', () => ['--app-dir', appDir]],
  ])('refuses %s', async (_, args) => {
    const server = launch(args())
    expect(await server.eventsUntil('failed')).toEqual([expect.objectContaining({ failure: 'bad-config' })])
    await server.exited
  })
})

it.each([{}, { MANUSCRIPT_SIGNER_FD: 'x' }, { MANUSCRIPT_SIGNER_FD: '4' }])('refuses an absent or invalid desktop signer before building', async (env) => {
  const server = launch(['--app-dir', appDir, '--port', String(await freePort())], { ...env, MANUSCRIPT_DESKTOP_SIGNER: '1' } as Record<string, string>)
  expect(await server.eventsUntil('failed')).toEqual([expect.objectContaining({ failure: 'bad-config' })])
  await server.exited
  expect(fs.existsSync(path.join(appDir, '.next'))).toBe(false)
})

it('adopts the private socket before building and leaves no signer descriptor in the build child', async () => {
  const port = await freePort()
  const server = launch(['--app-dir', appDir, '--port', String(port)], { MANUSCRIPT_DESKTOP_SIGNER: '1', MANUSCRIPT_SIGNER_FD: '4' }, true)
  const socket = server.child.stdio[4] as net.Socket
  let data = Buffer.alloc(0)
  for await (const part of socket.iterator({ destroyOnReturn: false })) {
    data = Buffer.concat([data, part])
    if (data.length >= 21 && data.length >= 21 + data.readUInt32BE(17)) break
  }
  expect(data.subarray(0, 5)).toEqual(Buffer.from([77, 83, 66, 82, 2]))
  expect(JSON.parse(data.subarray(21).toString())).toEqual({ op: 'hello', rid: 1, contractDigest: contractDigest() })
  expect(fs.existsSync(path.join(appDir, '.next'))).toBe(false)
  const body = Buffer.from(JSON.stringify({ op: 'helloAck', rid: 1, contractDigest: contractDigest(), quarantineBase: '/fixture/q' }))
  const header = Buffer.alloc(16); header[0] = 1; header[1] = 2; header.writeUInt32BE(body.length, 12)
  socket.write(Buffer.concat([data.subarray(0, 5), header, body]))
  await server.eventsUntil('ready')
  expect(JSON.parse(fs.readFileSync(path.join(appDir, 'signer-build.json'), 'utf8'))).toEqual({ socket: false, desktop: '1' })
  expect(await (await fetch('http://127.0.0.1:' + port + '/signer')).json()).toEqual({ adopted: true })
  server.child.stdin!.end()
  await server.exited
})
