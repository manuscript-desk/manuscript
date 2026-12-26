import http from 'node:http'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { cli, removeDir, tempWorkspace } from './helpers.ts'
import { startBoard } from './serve.ts'
import type { Board } from './serve.ts'

let board: Board
let port: number
let dir: string
let token: string

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

beforeAll(async () => {
  dir = tempWorkspace()
  board = await startBoard(dir)
  port = board.port
  token = board.token
})

afterAll(async () => {
  await board?.close()
  removeDir(dir)
})

function postOps(ops: unknown[]): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: '/api/canvas/ops', method: 'POST', headers: { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json', 'x-board-token': token } },
      (res) => {
        res.resume()
        res.on('end', () => resolve(res.statusCode ?? 0))
      },
    )
    req.on('error', reject)
    req.end(JSON.stringify({ ops }))
  })
}

it('20 CLI adds and 20 POSTed moves in parallel lose nothing', async () => {
  expect((await cli(dir, 'add-note', 'seed the canvas')).code).toBe(0)
  const ids = Array.from({ length: 20 }, (_, i) => `card-${i}`)
  const adds = ids.map((id) => cli(dir, 'add-card', '--id', id, '--title', `Card ${id}`, '--lane', 'bilayer-sweep'))
  const moves = Array.from({ length: 20 }, (_, i) => postOps([{ op: 'add-sticky', id: `s-${i}`, text: `sticky ${i}`, tint: 'blue' }, { op: 'move', node: `sticky:s-${i}`, x: i * 10, y: i }]))
  const results = await Promise.all([...adds, ...moves])
  const codes = results.map((r) => (typeof r === 'number' ? r : r.code))
  expect(codes.slice(0, 20)).toEqual(Array(20).fill(0))
  expect(codes.slice(20)).toEqual(Array(20).fill(200))

  const snapshot = JSON.parse((await cli(dir, 'get', '--json')).out)
  expect(snapshot.cards.map((c: { id: string }) => c.id).sort()).toEqual(ids.sort())
  expect(snapshot.board.stickies).toHaveLength(21)
  expect(snapshot.board.layout).toEqual(Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`sticky:s-${i}`, { x: i * 10, y: i }])))
  expect(await cli(dir, 'check')).toMatchObject({ code: 0 })
})
