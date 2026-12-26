import { workspace } from '../../lib/workspace/index.ts'
import { closeExperimentMaps, experimentMap } from '../server/store.ts'
import { spawn } from 'node:child_process'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { specHash } from '../canvas/model.ts'
import type { Run, Spec } from '../canvas/types.ts'

export const APP_ROOT = path.resolve(import.meta.dirname, '../../..')

export const NODE_ARGS = ['--no-warnings=ExperimentalWarning', 'scripts/board.ts']

export function tempWorkspace(): string {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-test-')))
  fs.mkdirSync(path.join(root, 'thesis/plans'), { recursive: true })
  fs.copyFileSync(path.join(import.meta.dirname, '../chapter/fixtures/chapter-1.tex'), path.join(root, 'thesis/plans/chapter-1.tex'))
  fs.writeFileSync(path.join(root, 'thesis/main.tex'), '')
  return root
}

export function removeDir(dir: string) {
  closeExperimentMaps()
  fs.rmSync(dir, { recursive: true, force: true })
}

export const testWorkspace = (root: string) => workspace({ MANUSCRIPT_ROOT: root })
export const testMap = (root: string) => experimentMap(testWorkspace(root))
export const dbFile = (root: string) => path.join(testWorkspace(root).dataDir, 'experiment-map.sqlite')

export function sql(root: string, statement: string, ...args: string[]): string {
  const db = new DatabaseSync(dbFile(root))
  try {
    db.exec('PRAGMA ignore_check_constraints = ON')
    const row = db.prepare(statement).get(...args) as Record<string, unknown> | undefined
    const first = row ? Object.values(row)[0] : undefined
    return first === undefined || first === null ? '' : String(first)
  } finally {
    db.close()
  }
}

export const cardText = (root: string, id: string) => sql(root, 'SELECT body FROM cards WHERE id = ?', id)
export const setCardText = (root: string, id: string, body: string) => sql(root, 'UPDATE cards SET body = ? WHERE id = ?', body, id)

export interface Cli {
  code: number
  out: string
  err: string
}

export function cli(dir: string, ...args: string[]): Promise<Cli> {
  return new Promise((resolve, reject) => {
    const child = spawn('node', [...NODE_ARGS, ...args], { cwd: APP_ROOT, env: { ...process.env, MANUSCRIPT_ROOT: dir } })
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (err += d))
    child.on('error', reject)
    child.on('close', (code) => resolve({ code: code ?? -1, out, err }))
  })
}

export const spec = (over: Partial<Spec> = {}): Spec => ({
  repo: 'benchmarks',
  step: 'train',
  args: ['--epochs', '3'],
  view: 'thermal',
  feature: 'retention',
  arm: 'frozen',
  seeds: [0, 1, 2],
  gpu: 'A100',
  timeout_s: 3600,
  cost_estimate_usd: 4.5,
  kill_rule: 'stop if the loss is NaN',
  protocol_sha: 'abc1234',
  ...over,
})

export async function runFor(s: Spec, over: Partial<Run> = {}): Promise<Run> {
  return {
    sha: 'abc1234',
    app_id: 'ap-1',
    spec_hash: await specHash(s),
    started: '2026-11-23T10:00:00.000Z',
    finished: '2026-11-23T11:00:00.000Z',
    outcome: 'succeeded',
    results_path: 'results/run-1.json',
    metrics: { auroc: 0.61 },
    counts: { n_pos: 120 },
    ...over,
  }
}

export interface FakePage {
  calls: { id: string; tool: string; input: unknown }[]
  updates: unknown[]
  emit: (event: string, data: unknown) => void
  close: () => Promise<void>
  onCall: (handler: (call: { id: string; tool: string; input: unknown }) => void) => void
}

export async function connectPage(port: number, token: string): Promise<FakePage> {
  const host = `127.0.0.1:${port}`
  const calls: FakePage['calls'] = []
  const updates: unknown[] = []
  let handler: Parameters<FakePage['onCall']>[0] = () => {}
  let conn = ''
  let req: http.ClientRequest | undefined
  let buffer = ''

  const onFrame = (frame: string) => {
    const event = /^event: (.*)$/m.exec(frame)?.[1]
    const data = /^data: (.*)$/m.exec(frame)?.[1]
    if (!event || data === undefined) return
    const value = JSON.parse(data)
    if (event === 'ready') conn = value.conn
    else if (event === 'page:call') {
      calls.push(value)
      handler(value)
    } else if (event === 'canvas:update') updates.push(value)
  }

  const closed = new Promise<void>((resolve) => {
    req = http.get({ host: '127.0.0.1', port, path: '/api/canvas/events', headers: { host, accept: 'text/event-stream' } }, (res) => {
      res.setEncoding('utf8')
      res.on('data', (chunk: string) => {
        buffer += chunk
        for (let end = buffer.indexOf('\n\n'); end !== -1; end = buffer.indexOf('\n\n')) {
          onFrame(buffer.slice(0, end))
          buffer = buffer.slice(end + 2)
        }
      })
      res.on('close', resolve)
    })
    req.on('error', () => resolve())
  })
  const deadline = Date.now() + 5000
  while (!conn && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10))
  if (!conn) throw new Error('the event stream sent no ready frame')

  let sending: Promise<unknown> = Promise.resolve()
  return {
    calls,
    updates,
    onCall: (h) => {
      handler = h
    },
    emit: (event, data) => {
      sending = sending.then(
        () =>
          new Promise<void>((resolve) => {
            const body = JSON.stringify({ conn, event, data })
            const post = http.request(
              { host: '127.0.0.1', port, path: '/api/canvas/page', method: 'POST', headers: { host, origin: `http://${host}`, 'content-type': 'application/json', 'x-board-token': token } },
              (res) => {
                res.resume()
                res.on('end', () => resolve())
              },
            )
            post.on('error', () => resolve())
            post.end(body)
          }),
      )
    },
    close: async () => {
      req?.destroy()
      await closed
    },
  }
}
