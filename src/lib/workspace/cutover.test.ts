import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ensureOperationalReady, verifyOperationalReady } from './cutover.ts'
import { workspace } from './index.ts'

const exec = promisify(execFile)
let tmp: string, root: string, legacy: string
const selected = (data = 'dest') => workspace({ MANUSCRIPT_ROOT: root, MANUSCRIPT_DATA_DIR: path.join(tmp, data) })
const writer = 'backup/writer.json'
const owner = JSON.stringify({ writerId: randomUUID(), format: 1, createdAt: new Date().toISOString() }, null, 3) + '\n'
const records = { [writer]: owner, 'sessions/thesis.json': '{"messages": []}', 'runs/Run-1.json': '{"runId":"Run-1"}',
  'threads/a-b.json': '{"items":[]}', ['research/evidence/' + 'a'.repeat(64) + '.json']: '{"part":"quotes"}' }
const recovery = { status: { reason: 'storage-needs-recovery' } }
const busy = { status: { reason: 'storage-busy' } }
const binding = () => path.join(root, '.manuscript-storage/binding.json')
async function put(base: string, rel: string, bytes: string) {
  const file = path.join(base, rel)
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  await fs.writeFile(file, bytes, { mode: 0o600 })
  return file
}
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
async function snapshot(base: string): Promise<unknown> {
  const stat = await fs.lstat(base)
  return [stat.ino, stat.mtimeMs, stat.ctimeMs, stat.isDirectory()
    ? await Promise.all((await fs.readdir(base)).sort().map(async name => [name, await snapshot(path.join(base, name))]))
    : sha(await fs.readFile(base))]
}
beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'storage-cutover-')))
  root = path.join(tmp, 'checkout')
  legacy = path.join(root, '.manuscript')
  await fs.mkdir(legacy, { recursive: true })
})
afterEach(async () => { vi.restoreAllMocks(); await fs.rm(tmp, { recursive: true, force: true }) })

it('copies only durable records, with private modes and the session timestamp, without changing the legacy tree', async () => {
  const ws = selected()
  for (const [file, bytes] of Object.entries(records)) await put(legacy, file, bytes)
  const session = 'sessions/thesis.json'
  await fs.utimes(path.join(legacy, session), 1_600_000_000, 1_600_000_000.123456)
  const dead = await put(legacy, 'lock.json', JSON.stringify({ pid: 2147483647, startedAt: new Date(0).toISOString(), runId: 'old', sectionId: 'old' }))
  await fs.utimes(dead, 1, 1)
  for (const ignored of ['runs/save.tmp', 'latex/out/doc.json', 'figure-previews/cache.json']) await put(legacy, ignored, 'ignored')
  const before = await snapshot(legacy)
  const sourceTimes = await fs.stat(path.join(legacy, session))
  await ensureOperationalReady(ws)
  const copyTimes = await fs.stat(path.join(ws.dataDir, session))
  expect(copyTimes.atime.toISOString()).toBe(sourceTimes.atime.toISOString())
  expect(await snapshot(legacy)).toEqual(before)
  expect(await fs.readFile(path.join(root, '.manuscript-storage/.gitignore'), 'utf8')).toBe('*\n')
  for (const [rel, bytes] of Object.entries(records)) {
    const file = path.join(ws.dataDir, rel)
    expect(await fs.readFile(file, 'utf8')).toBe(bytes)
    expect((await fs.stat(file)).mode & 0o777).toBe(0o600)
    expect((await fs.stat(path.dirname(file))).mode & 0o777).toBe(0o700)
  }
  expect((await fs.stat(path.join(ws.dataDir, session))).mtime.toISOString()).toBe((await fs.stat(path.join(legacy, session))).mtime.toISOString())
  expect((await fs.readdir(ws.dataDir)).sort()).toEqual(['backup', 'research', 'runs', 'sessions', 'storage-ready.json', 'threads'])
  expect(await fs.readdir(path.join(ws.dataDir, 'runs'))).toEqual(['Run-1.json'])
  await fs.unlink(path.join(ws.dataDir, session))
  await ensureOperationalReady(ws)
  await expect(fs.stat(path.join(ws.dataDir, session))).rejects.toHaveProperty('code', 'ENOENT')
  expect(await snapshot(legacy)).toEqual(before)
})

it.each(['backup/writer.lock', 'backup/writer.json.tmp', 'sessions/thesis.json.lock', 'lock.json.break', '.break', 'lock.json'])('defers to a legacy writer: %s', async file => {
  await put(legacy, file, file === 'lock.json' ? JSON.stringify({ pid: process.pid, runId: 'a', sectionId: '', startedAt: new Date().toISOString() }) : '')
  await expect(ensureOperationalReady(selected())).rejects.toMatchObject(busy)
  await expect(fs.stat(binding())).rejects.toHaveProperty('code', 'ENOENT')
})

it.each(['owner', 'extra-field', 'malformed-json', 'unexpected-name', 'source-link', 'parent-link', 'hard-link', 'fifo', 'destination-parent-link', 'destination-link', 'divergent', 'tombstone'])('preserves both sides of an ambiguous cutover: %s', async kind => {
  const ws = selected()
  const session = await put(legacy, 'sessions/thesis.json', records['sessions/thesis.json'])
  if (kind === 'owner' || kind === 'extra-field') await put(legacy, writer, kind === 'owner' ? '{}' : JSON.stringify({ ...JSON.parse(owner), extra: false }))
  if (kind === 'malformed-json') await put(legacy, 'runs/a.json', 'bad')
  if (kind === 'unexpected-name') await put(legacy, 'threads/Upper.json', '{}')
  if (kind === 'source-link') await fs.symlink(session, path.join(legacy, 'sessions', 'c-' + randomUUID() + '.json'))
  if (kind === 'parent-link') await fs.symlink(path.dirname(session), path.join(legacy, 'runs'))
  if (kind === 'hard-link') await fs.link(session, path.join(tmp, 'linked'))
  if (kind === 'fifo') await exec('mkfifo', [path.join(legacy, 'sessions', 'pipe')])
  if (kind === 'destination-parent-link' || kind === 'destination-link') {
    await fs.mkdir(ws.dataDir, { recursive: true })
    if (kind === 'destination-parent-link') await fs.symlink(path.dirname(session), path.join(ws.dataDir, 'sessions'))
    else { await fs.mkdir(path.join(ws.dataDir, 'sessions')); await fs.symlink(session, path.join(ws.dataDir, 'sessions/thesis.json')) }
  }
  if (kind === 'divergent' || kind === 'tombstone') await put(ws.dataDir, 'sessions/thesis.json', kind === 'divergent' ? '{}' : '{"version":2,"id":"legacy-thesis","deleted":true,"revision":2}')
  await expect(ensureOperationalReady(ws)).rejects.toMatchObject(recovery)
  await expect(fs.stat(binding())).rejects.toHaveProperty('code', 'ENOENT')
  expect(await fs.readFile(session, 'utf8')).toBe(records['sessions/thesis.json'])
})

it.each(['legacy', 'destination'])('never mints a new writer over a %s cloud placeholder', async side => {
  const ws = selected()
  await put(side === 'legacy' ? legacy : ws.dataDir, 'backup/.writer.json.icloud', '')
  await expect(ensureOperationalReady(ws)).rejects.toMatchObject(recovery)
  await expect(fs.stat(path.join(ws.dataDir, writer))).rejects.toHaveProperty('code', 'ENOENT')
})

it('resumes an identical partial copy, preserving an existing destination writer and destination-only records', async () => {
  const ws = selected()
  await put(ws.dataDir, writer, owner)
  await put(ws.dataDir, 'threads/extra.json', '{}')
  for (const base of [ws.dataDir, legacy]) await put(base, 'runs/a.json', '{"runId":"a"}')
  const partial = 'sessions/thesis.json'
  for (const base of [legacy, ws.dataDir]) await put(base, partial, '{"messages":[]}')
  await fs.utimes(path.join(legacy, partial), 42, 42)
  await ensureOperationalReady(ws)
  expect((await fs.stat(path.join(ws.dataDir, partial))).mtimeMs).toBe(42000)
  expect(await fs.readFile(path.join(ws.dataDir, writer), 'utf8')).toBe(owner)
  expect(await fs.readFile(path.join(ws.dataDir, 'threads/extra.json'), 'utf8')).toBe('{}')
})

it('finishes a ready receipt interrupted before binding without replaying legacy files', async () => {
  const ws = selected()
  const link = fs.link.bind(fs)
  const fail = vi.spyOn(fs, 'link').mockImplementation(async (src, dst) => {
    if (dst === binding()) throw new Error('interrupted')
    await link(src, dst)
  })
  await expect(ensureOperationalReady(ws)).rejects.toMatchObject(recovery)
  const ready = JSON.parse(await fs.readFile(path.join(ws.dataDir, 'storage-ready.json'), 'utf8'))
  fail.mockRestore()
  await put(legacy, writer, 'corrupt')
  await ensureOperationalReady(ws)
  expect(JSON.parse(await fs.readFile(binding(), 'utf8'))).toEqual(ready.binding)
})

it('refuses a source that changed during copying', async () => {
  const ws = selected()
  const rel = 'runs/a.json'
  const src = await put(legacy, rel, '{}')
  const link = fs.link.bind(fs)
  vi.spyOn(fs, 'link').mockImplementation(async (a, b) => {
    await link(a, b)
    if (b === path.join(ws.dataDir, rel)) await fs.writeFile(src, '{"other":true}')
  })
  await expect(ensureOperationalReady(ws)).rejects.toMatchObject(recovery)
  await expect(fs.stat(binding())).rejects.toHaveProperty('code', 'ENOENT')
})

it.each(['store', 'writer', 'digest', 'ready', 'generation', 'dataKey', 'replaced directory'])('refuses a missing or mismatched bound store: %s', async kind => {
  const ws = selected()
  await ensureOperationalReady(ws)
  const p = path.join(ws.dataDir, writer)
  if (kind === 'store') await fs.rm(ws.dataDir, { recursive: true })
  if (kind === 'writer') await fs.unlink(p)
  if (kind === 'digest') await fs.appendFile(p, ' ')
  if (kind === 'ready') await fs.unlink(path.join(ws.dataDir, 'storage-ready.json'))
  if (kind === 'replaced directory') {
    await fs.rename(ws.dataDir, ws.dataDir + '-old')
    await fs.cp(ws.dataDir + '-old', ws.dataDir, { recursive: true })
  }
  if (kind === 'generation' || kind === 'dataKey') {
    const b = JSON.parse(await fs.readFile(binding(), 'utf8'))
    await fs.writeFile(binding(), JSON.stringify({ ...b, [kind]: kind === 'generation' ? randomUUID() : 'a'.repeat(64) }))
  }
  await expect(verifyOperationalReady(ws)).rejects.toMatchObject(recovery)
  await expect(ensureOperationalReady(ws)).rejects.toMatchObject(recovery)
  if (kind !== 'replaced directory') await expect(ensureOperationalReady({ ...ws })).rejects.toMatchObject(recovery)
  if (kind === 'store' || kind === 'writer') await expect(fs.stat(p)).rejects.toHaveProperty('code', 'ENOENT')
})

it('waits for exclusion for a bounded time without stealing even a live owner', async () => {
  const file = await put(root, '.manuscript-storage/.cutover.lock/owner.json', owner)
  await fs.writeFile(file, JSON.stringify({ id: randomUUID(), pid: process.pid, startedAt: new Date().toISOString() }))
  const before = await fs.readFile(file)
  await expect(ensureOperationalReady(selected())).rejects.toMatchObject(busy)
  expect(await fs.readFile(file)).toEqual(before)
})

it.each([false, true])('serialises four processes on one checkout (competing destinations: %s)', async competing => {
  const destinations = ['one', competing ? 'two' : 'one', 'one', competing ? 'two' : 'one']
  const results = await Promise.all(destinations.map(data => exec(process.execPath, ['--input-type=module', '-e', `
    import { ensureOperationalReady } from './src/lib/workspace/cutover.ts'
    import { workspace } from './src/lib/workspace/index.ts'
    const ws = workspace({ MANUSCRIPT_ROOT: process.argv[1], MANUSCRIPT_DATA_DIR: process.argv[2] })
    try { await ensureOperationalReady(ws); console.log('ok') } catch (e) { console.log(e.status.reason) }
  `, root, path.join(tmp, data)], { cwd: path.resolve(import.meta.dirname, '../../..') }).then(r => r.stdout.trim())))
  const winning = destinations[results.indexOf('ok')]
  expect(winning).toBeDefined()
  expect(results).toEqual(destinations.map(d => d === winning ? 'ok' : 'storage-needs-recovery'))
  await verifyOperationalReady(selected(winning))
  if (competing) await expect(fs.stat(selected(winning === 'one' ? 'two' : 'one').dataDir)).rejects.toHaveProperty('code', 'ENOENT')
})
