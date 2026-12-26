import { createHash, randomUUID } from 'node:crypto'
import type { Stats } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { code, directory, inspect, insist, publish, readPlain, restoreTimes, stamp } from './cutover-files.ts'
import type { Workspace } from './index.ts'
import { STORAGE_BINDING_DIR } from './names.ts'
import { ownerSchema, type BackupOwner } from './owner.ts'
import { unavailable, WorkspaceUnavailable } from './resolve.ts'

const hash = (value: Buffer | string) => createHash('sha256').update(value).digest('hex')
const encode = (value: unknown) => Buffer.from(JSON.stringify(value) + '\n')
const digest = z.string().regex(/^[0-9a-f]{64}$/)
const bindingSchema = z.strictObject({ format: z.literal(2), dataKey: digest, generation: z.uuid() })
const readySchema = z.strictObject({ format: z.literal(2), binding: bindingSchema, ownerDigest: digest })
type Binding = z.infer<typeof bindingSchema>
const writer = 'backup/writer.json'
const layouts = [
  ['backup', /^writer\.json$/],
  ['runs', /^[A-Za-z0-9_-]{1,64}\.json$/],
  ['sessions', /^(?:thesis|[a-f0-9]{40}|c-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.json$/],
  ['threads', /^[a-z0-9_-]{1,80}\.json$/],
  ['research/evidence', /^[0-9a-f]{64}\.json$/],
] as const

function locations(ws: Workspace) {
  const checkout = path.join(ws.root, STORAGE_BINDING_DIR)
  return { checkout, lock: path.join(checkout, '.cutover.lock'), binding: path.join(checkout, 'binding.json'),
    ready: path.join(ws.dataDir, 'storage-ready.json'), owner: path.join(ws.dataDir, writer) }
}

const json = (bytes: Buffer): unknown => JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
async function record<T>(file: string, schema: z.ZodType<T>) {
  const found = await readPlain(file)
  return found ? schema.parse(json(found.bytes)) : null
}

function busy(ws: Workspace): never {
  throw new WorkspaceUnavailable(unavailable('storage-busy', 'Another writer may be using this workspace. Retry when it is idle.', ws.root))
}

async function checked<T>(ws: Workspace, work: () => Promise<T>) {
  try { return await work() } catch (error) {
    if (error instanceof WorkspaceUnavailable) throw error
    throw new WorkspaceUnavailable(unavailable('storage-needs-recovery', 'The workspace storage could not be verified. Restore or reconcile the stored files before continuing.', ws.root))
  }
}

async function exclusive<T>(ws: Workspace, work: () => Promise<T>) {
  const { checkout, lock } = locations(ws)
  insist(await directory(ws.root), 'The checkout is missing.')
  await directory(checkout, true)
  await fs.writeFile(path.join(checkout, '.gitignore'), '*\n', { flag: 'wx', mode: 0o600 })
    .catch((error: unknown) => { if (code(error) !== 'EEXIST') throw error })
  const deadline = performance.now() + 2000
  for (;;) {
    try { await fs.mkdir(lock, { mode: 0o700 }); break } catch (error) {
      if (code(error) !== 'EEXIST') throw error
      if (performance.now() >= deadline) busy(ws)
      await delay(30)
    }
  }
  const id = randomUUID()
  const file = path.join(lock, 'owner.json')
  await fs.writeFile(file, encode({ id, pid: process.pid, startedAt: new Date().toISOString() }), { flag: 'wx', mode: 0o600 })
  try { return await work() } finally {
    const owner = await record(file, z.object({ id: z.uuid() }))
    if (owner?.id === id) {
      await fs.unlink(file)
      await fs.rmdir(lock)
    }
  }
}

async function quiet(ws: Workspace, legacy: string) {
  if (!await directory(legacy)) return
  for (const rel of ['lock.json.break', '.break', 'backup/writer.lock', 'backup/writer.json.tmp']) {
    const file = path.join(/* turbopackIgnore: true */ legacy, rel)
    if (await directory(path.dirname(file)) && await inspect(file)) busy(ws)
  }
  const sessions = path.join(legacy, 'sessions')
  if (await directory(sessions) && (await fs.readdir(sessions)).some(name => name.endsWith('.lock'))) busy(ws)
  const file = path.join(legacy, 'lock.json')
  if (!await inspect(file)) return
  try {
    const lock = await readPlain(file)
    if (!lock) return
    const { pid, startedAt } = z.object({ pid: z.number().int().positive(), startedAt: z.iso.datetime(),
      runId: z.string(), sectionId: z.string() }).parse(json(lock.bytes))
    if (Date.now() - Math.max(Date.parse(startedAt), lock.stat.mtimeMs) < 5000) busy(ws)
    try { process.kill(pid, 0) } catch (error) { if (code(error) === 'ESRCH') return }
  } catch { busy(ws) }
  busy(ws)
}

async function inventory(base: string) {
  const files = new Map<string, { identity: string; sum: string; times: Stats }>()
  for (const [area, pattern] of layouts) {
    const dir = path.join(/* turbopackIgnore: true */ base, area)
    if (!await directory(dir)) continue
    for (const name of (await fs.readdir(/* turbopackIgnore: true */ dir)).sort()) {
      const file = path.join(/* turbopackIgnore: true */ dir, name)
      insist(!name.toLowerCase().endsWith('.json.icloud'), 'A record is not available locally.')
      if (!name.toLowerCase().endsWith('.json')) {
        const stat = await fs.lstat(file)
        insist(stat.isFile() && stat.nlink === 1, 'Unexpected entry among the legacy records.')
        continue
      }
      insist(pattern.test(name), 'Unrecognised legacy record name.')
      const source = await readPlain(file)
      insist(source, 'A legacy record disappeared.')
      const value = json(source.bytes)
      insist(value !== null && typeof value === 'object' && !Array.isArray(value), 'Invalid legacy JSON record.')
      const rel = area + '/' + name
      const sum = hash(source.bytes)
      if (rel === writer) ownerSchema.parse(value)
      files.set(rel, { identity: stamp(source.stat), sum, times: source.stat })
    }
  }
  return files
}

async function readOwner(file: string) {
  const found = await readPlain(file)
  insist(found, 'The backup writer is missing.')
  return { owner: ownerSchema.parse(json(found.bytes)), sum: hash(found.bytes) }
}

const sameBinding = (a: Binding, b: Binding) => a.generation === b.generation && a.dataKey === b.dataKey
type Identity = { dev: number; ino: number; generation: string; ownerDigest: string }
const admitted = new WeakMap<Workspace, Identity>()

async function verify(ws: Workspace) {
  const p = locations(ws)
  const [dir, binding, ready, { sum, owner }] = await Promise.all([directory(ws.dataDir), record(p.binding, bindingSchema),
    record(p.ready, readySchema), readOwner(p.owner)])
  insist(dir && binding && ready && binding.dataKey === hash(ws.dataDir) && sameBinding(binding, ready.binding) &&
    sum === ready.ownerDigest, 'The storage receipts or backup writer do not match.')
  const previous = admitted.get(ws)
  insist(!previous || (previous.dev === dir.dev && previous.ino === dir.ino && previous.generation === binding.generation &&
    previous.ownerDigest === sum), 'The operational store was replaced.')
  admitted.set(ws, { dev: dir.dev, ino: dir.ino, generation: binding.generation, ownerDigest: sum })
  return owner
}

export const verifyOperationalReady = (ws: Workspace) => checked(ws, () => verify(ws))

async function bootstrap(ws: Workspace) {
  const p = locations(ws)
  const binding = await record(p.binding, bindingSchema)
  if (!binding) {
    const dataKey = hash(ws.dataDir)
    let ready = await record(p.ready, readySchema)
    if (ready) {
      insist(ready.binding.dataKey === dataKey && ready.ownerDigest === (await readOwner(p.owner)).sum, 'Orphan receipt does not match its store.')
    } else {
      const legacy = path.join(ws.root, '.manuscript')
      await quiet(ws, legacy)
      await quiet(ws, ws.dataDir)
      const first = await inventory(legacy)
      const existing = await inventory(ws.dataDir)
      for (const [rel, entry] of first) {
        const partial = existing.get(rel)
        insist(!partial || partial.sum === entry.sum, 'A partial copy differs from the legacy record.')
        const source = await readPlain(path.join(/* turbopackIgnore: true */ legacy, rel))
        insist(source && stamp(source.stat) === entry.identity && hash(source.bytes) === entry.sum, 'A legacy record changed.')
        await publish(path.join(ws.dataDir, rel), source.bytes, entry.times)
      }
      if (!first.has(writer) && !existing.has(writer)) {
        await publish(p.owner, encode({ format: 1, writerId: randomUUID(), createdAt: new Date().toISOString() }))
      }
      const ownerDigest = (await readOwner(p.owner)).sum
      const priorOwner = first.get(writer) ?? existing.get(writer)
      insist(!priorOwner || priorOwner.sum === ownerDigest, 'Backup owner changed.')
      const [second, copied] = await Promise.all([inventory(legacy), inventory(ws.dataDir)])
      insist(first.size === second.size && [...first].every(([rel, entry]) =>
        second.get(rel)?.identity === entry.identity && second.get(rel)?.sum === entry.sum && copied.get(rel)?.sum === entry.sum),
      'The legacy inventory or its copy changed.')
      insist([...existing].every(([rel, entry]) => copied.get(rel)?.sum === entry.sum), 'A destination record changed.')
      for (const [rel, entry] of first) {
        await restoreTimes(path.join(ws.dataDir, rel), copied.get(rel)!.times, entry.times)
      }
      await quiet(ws, legacy)
      await quiet(ws, ws.dataDir)
      ready = { format: 2, binding: { format: 2, dataKey, generation: randomUUID() }, ownerDigest }
      await publish(p.ready, encode(ready))
    }
    await publish(p.binding, encode(ready.binding))
  }
  return verify(ws)
}

const opening = new WeakMap<Workspace, Promise<BackupOwner>>()
export function ensureOperationalReady(ws: Workspace): Promise<BackupOwner> {
  let pending = opening.get(ws)
  if (!pending) {
    const work = admitted.has(ws) ? verifyOperationalReady(ws) : checked(ws, () => exclusive(ws, () => bootstrap(ws)))
    pending = work.finally(() => opening.delete(ws))
    opening.set(ws, pending)
  }
  return pending
}
