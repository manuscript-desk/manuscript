import { lstatSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { openStorage, type Workspace } from '../../lib/workspace/index.ts'
import { applyOps, canvasRev, emptyBoard, integrityErrors, privacyErrors, schemaErrors } from '../canvas/model.ts'
import type { Actor, Canvas, CanvasSnapshot, Op, OpResult } from '../canvas/types.ts'
import { chapterIndex, loadChapter } from '../chapter/source.ts'
import { busy, openDb, type Stamp } from './db.ts'
import { CanvasError, canvasToDocs, docsToCanvas, docsToFiles, readLegacyCanvasFolder, type CanvasFile } from './docs.ts'

export { CanvasError }
type Source = { kind: 'folder'; dir: string } | { kind: 'empty' }
export interface ExperimentMap {
  read(): Promise<CanvasSnapshot>
  stamp(): Promise<Stamp>
  commit(ops: Op[], actor: Actor): Promise<OpResult & { snapshot: CanvasSnapshot }>
  watch(onChange: () => void): () => void
  exportFiles(): Promise<CanvasFile[]>
  restore(source: Source): Promise<CanvasSnapshot>
}

export async function snapshotOf(canvas: Canvas, seq = 0): Promise<CanvasSnapshot> {
  return { ...canvas, rev: await canvasRev(canvas), seq }
}

async function checked(canvas: Canvas, rev?: string) {
  const errors = schemaErrors(canvas)
  if (!errors.length) errors.push(...privacyErrors(canvas))
  if (!errors.length) errors.push(...await integrityErrors(canvas))
  if (errors.length) throw new CanvasError(errors.slice(0, 20))
  const snap = await snapshotOf(canvas)
  if (rev !== undefined && snap.rev !== rev) throw new CanvasError(['The stored Experiment Map revision does not match its documents.'])
  return snap
}

const lost = () => new CanvasError(['The Experiment Map database has lost its board. Run npm run board -- import <folder> with a complete export, or import --empty to start again.'])
const occupied = () => new CanvasError(['The Experiment Map already has a board. Import never replaces an existing board.'])
const stat = (file: string) => lstatSync(file, { throwIfNoEntry: false })
const delay = () => new Promise(resolve => setTimeout(resolve, 2 + Math.random() * 12))

async function retryBusy<T>(action: () => T): Promise<T> {
  const until = Date.now() + 20_000
  for (;;) {
    try { return action() } catch (error) {
      if (!busy(error) || Date.now() >= until) throw error
      await delay()
    }
  }
}

function mapFor(ws: Workspace) {
  const storage = openStorage(ws)
  const marker = storage.tree.experimentMapWitness
  const state = path.dirname(marker)
  const file = path.join(ws.dataDir, 'experiment-map.sqlite')
  let db: ReturnType<typeof openDb> | undefined
  let identity: { dev: number; ino: number } | undefined
  let started: Promise<void> | undefined
  let closed = false
  let poll: NodeJS.Timeout | undefined
  const listeners = new Set<() => void>()
  const notify = () => { for (const callback of listeners) callback() }

  function connection(open = false) {
    if (closed) throw new CanvasError(['The Experiment Map has closed.'])
    const s = stat(file)
    if (db) {
      if (s?.dev !== identity?.dev || s?.ino !== identity?.ino) throw lost()
      return db
    }
    if (!open) throw new CanvasError(['The Experiment Map is not open.'])
    if (!stat(ws.root)?.isDirectory() || (stat(state) && !stat(state)?.isDirectory()) || (s && !s.isFile()))
      throw new CanvasError(['The Experiment Map storage folder is unavailable.'])
    db = openDb(file)
    identity = stat(file)
    return db
  }

  function ensureMarker() {
    mkdirSync(state, { recursive: true, mode: 0o700 })
    try { writeFileSync(path.join(state, '.gitignore'), '*\n', { flag: 'wx' }) } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
    try { writeFileSync(marker, '{"format":1}\n', { flag: 'wx', mode: 0o600, flush: true }) } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || !stat(marker)?.isFile()) throw error
    }
  }

  async function initialise(source?: Source) {
    const conn = await retryBusy(() => connection(true))
    if (conn.stamp()) {
      if (source) throw occupied()
    } else {
      if (!source && stat(marker)) {
        if (!conn.stamp()) throw lost()
      } else {
        const input = source?.kind === 'empty' ? null : await readLegacyCanvasFolder(
          source?.dir ?? path.join(ws.root, 'manuscript/canvas'), !!source)
        if (!input && source?.kind === 'folder') throw new CanvasError(['No canvas export was found in that folder.'])
        const snap = await checked(input ? docsToCanvas(input) : { board: emptyBoard(), cards: [] })
        const origin = { kind: source ? 'restore' : input ? 'legacy' : 'empty', at: new Date().toISOString() }
        const docs = canvasToDocs(snap)
        const created = await retryBusy(() => conn.initialise(docs, snap.rev, origin, !!source))
        if (source && !created) throw occupied()
      }
    }
    ensureMarker()
  }

  async function ready() {
    await storage.state.ensure('read')
    return started ??= initialise().catch(error => { started = undefined; throw error })
  }

  async function readChecked() {
    await ready()
    const docs = connection().docs()
    if (!docs) throw lost()
    return { docs, snapshot: await checked(docsToCanvas(docs), docs.rev) }
  }

  const map: ExperimentMap = {
    async read() { return (await readChecked()).snapshot },
    async stamp() {
      await ready()
      const stamp = connection().stamp()
      if (!stamp) throw lost()
      return stamp
    },
    async exportFiles() { return docsToFiles(canvasToDocs(await map.read())) },
    async restore(source) {
      await storage.state.ensure()
      await initialise(source)
      const snapshot = await map.read()
      notify()
      return snapshot
    },
    async commit(ops, actor) {
      const ctx = { actor, now: new Date().toISOString(), ...chapterIndex(await loadChapter(ws.root)) }
      const deadline = Date.now() + 20_000
      for (;;) {
        const { docs, snapshot } = await readChecked()
        const result = await applyOps({ board: snapshot.board, cards: snapshot.cards }, ops, ctx)
        if (!result.ok) return { ...result, snapshot }
        const next = await snapshotOf(result.canvas)
        if (snapshot.rev === next.rev) return { ...result, snapshot }
        const texts = canvasToDocs(next)
        const upserts = new Map([...texts.cards].filter(([id, body]) => docs.cards.get(id) !== body))
        try {
          await storage.state.ensure()
          if (connection().swap(docs.generation, docs.rev, next.rev, texts.board === docs.board ? null : texts.board, upserts, docs.dataVersion)) {
            notify()
            return { ...result, snapshot: next }
          }
        } catch (error) { if (!busy(error)) throw error }
        if (Date.now() > deadline) throw new CanvasError(['The Experiment Map is busy. Please try again.'])
        await delay()
      }
    },
    watch(callback) {
      if (!poll) {
        let version: number | undefined
        let sampling = false
        const sample = async () => {
          if (sampling) return
          sampling = true
          try {
            await storage.state.ensure('read')
            if (poll !== timer || closed) return
            const next = connection(true).dataVersion()
            if (version !== undefined && next !== version) notify()
            version = next
          } catch (error) {
            if (poll === timer && !busy(error)) { clearInterval(timer); poll = undefined }
          } finally { sampling = false }
        }
        const timer = setInterval(() => { void sample() }, 200).unref()
        poll = timer
        void sample()
      }
      listeners.add(callback)
      return () => {
        listeners.delete(callback)
        if (!listeners.size) { clearInterval(poll); poll = undefined }
      }
    },
  }
  return { map, close() { closed = true; clearInterval(poll); listeners.clear(); db?.close() } }
}

const KEY = Symbol.for('manuscript.experiment-map.stores')
const holder = globalThis as typeof globalThis & { [KEY]?: Map<string, ReturnType<typeof mapFor>> }
export function experimentMap(ws: Workspace): ExperimentMap {
  if (!holder[KEY]) { holder[KEY] = new Map(); process.once('exit', closeExperimentMaps) }
  const maps = holder[KEY]
  const existing = maps.get(ws.dataDir)
  if (existing) return existing.map
  const handle = mapFor(ws)
  maps.set(ws.dataDir, handle)
  return handle.map
}

export function closeExperimentMaps(): void {
  for (const store of holder[KEY]?.values() ?? []) {
    try { store.close() } catch { console.warn('The Experiment Map could not finish its checkpoint.') }
  }
  holder[KEY]?.clear()
}
