import { constants } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { ID_PATTERN, isRecordedCard, type Board, type Canvas, type Card } from '../canvas/types.ts'

export interface DocTexts { board: string; cards: ReadonlyMap<string, string> }
export interface CanvasFile { path: string; text: string }

const CANVAS_ERROR = Symbol.for('manuscript.experiment-map.canvas-error')
export class CanvasError extends Error {
  readonly [CANVAS_ERROR] = true
  readonly errors: string[]
  constructor(errors: string[]) {
    super(errors.join('; '))
    this.errors = errors
  }
  static [Symbol.hasInstance](value: unknown): value is CanvasError {
    return value instanceof Error && (value as { [CANVAS_ERROR]?: unknown })[CANVAS_ERROR] === true
  }
}

const pick = (o: object, keys: readonly string[]) => Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, (o as Record<string, unknown>)[k]]))
const sortedKeys = <T,>(o: Record<string, T>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
const json = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`

export function serializeBoard(b: Board): string {
  return json({
    version: b.version,
    lanes: b.lanes.map((l) => pick(l, ['id', 'label', 'summary'])),
    hidden: b.hidden,
    layout: sortedKeys(Object.fromEntries(Object.entries(b.layout).map(([k, p]) => [k, pick(p, ['x', 'y'])]))),
    stickies: b.stickies.map((s) => pick(s, ['id', 'text', 'tint'])),
    edges: b.edges.map((e) => pick(e, ['id', 'source', 'target', 'sourceHandle', 'targetHandle', 'label'])),
  })
}

export function serializeCard(c: Card): string {
  if (isRecordedCard(c)) return json({
    ...pick(c, ['kind', 'id', 'title', 'lane', 'status', 'question', 'dataset', 'model', 'completedOn', 'summary']),
    evidence: { ...pick(c.evidence, ['repo', 'sha', 'results_path']), metrics: sortedKeys(c.evidence.metrics), counts: sortedKeys(c.evidence.counts) },
    log: c.log.map((e) => pick(e, ['at', 'by', 'text'])),
    ...pick(c, ['created', 'updated']),
  })
  return json({
    ...pick(c, ['id', 'title', 'lane', 'status', 'question', 'dataset', 'model']),
    spec: c.spec && pick(c.spec, ['repo', 'step', 'args', 'view', 'feature', 'arm', 'seeds', 'gpu', 'timeout_s', 'cost_estimate_usd', 'kill_rule', 'protocol_sha']),
    approval: c.approval && pick(c.approval, ['at', 'by', 'via', 'spec_hash']),
    runs: c.runs.map((r) => ({
      ...pick(r, ['sha', 'app_id', 'spec_hash', 'started', 'finished', 'outcome', 'results_path']),
      metrics: sortedKeys(r.metrics),
      counts: sortedKeys(r.counts),
    })),
    log: c.log.map((e) => pick(e, ['at', 'by', 'text'])),
    ...pick(c, ['created', 'updated']),
  })
}

export function canvasToDocs(canvas: Canvas): DocTexts {
  return { board: serializeBoard(canvas.board), cards: new Map(canvas.cards.map(c => [c.id, serializeCard(c)])) }
}

function parse(text: string, label: string) {
  try { return JSON.parse(text) } catch { throw new CanvasError([`${label}: not valid JSON`]) }
}

export function docsToCanvas(docs: DocTexts): Canvas {
  const cards: Card[] = []
  for (const [id, text] of docs.cards) {
    const card = parse(text, 'card')
    if (!ID_PATTERN.test(id) || card?.id !== id) throw new CanvasError(['The card id must match its document name.'])
    cards.push(card)
  }
  return { board: parse(docs.board, 'board.json'), cards }
}

export function docsToFiles(docs: DocTexts): CanvasFile[] {
  return [{ path: 'board.json', text: docs.board }, ...[...docs.cards].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([id, text]) => ({ path: `cards/${id}.json`, text }))]
}

const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT'
const unsafe = () => new CanvasError(['The legacy canvas is incomplete, changing or contains an unsafe file. Restore a complete export.'])
const stamp = (s: import('node:fs').BigIntStats) => [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':')

async function inventory(dir: string, boardOnly: boolean) {
  const entries = new Map<string, string>()
  for (const folder of ['', 'cards']) {
    const base = path.join(/* turbopackIgnore: true */ dir, folder)
    const stat = await fs.lstat(base, { bigint: true }).catch(error => { if (missing(error) && boardOnly && folder) return null; throw error })
    if (!stat) continue
    if (!stat.isDirectory() || await fs.realpath(base) !== base) throw unsafe()
    entries.set(folder, stamp(stat))
    for (const name of (await fs.readdir(base)).sort()) {
      if (!folder && ['.lock', '.lock.break', '.journal.json'].includes(name))
        throw new CanvasError(['An unfinished legacy canvas transaction needs attention before import.'])
      if (!folder && name === 'cards') continue
      const s = await fs.lstat(path.join(base, name), { bigint: true })
      if (!s.isFile()) throw unsafe()
      if (name === '.DS_Store' || name === '.gitkeep') continue
      if (folder ? !(name.endsWith('.json') && ID_PATTERN.test(name.slice(0, -5))) : name !== 'board.json') throw unsafe()
      entries.set(path.join(/* turbopackIgnore: true */ folder, name), stamp(s))
    }
  }
  if (!entries.has('board.json')) throw unsafe()
  return entries
}

async function assertRealAncestors(dir: string): Promise<boolean> {
  for (let at = dir; ; at = path.dirname(at)) {
    const s = await fs.lstat(at).catch(error => { if (missing(error)) return null; throw error })
    if (s) {
      if (!s.isDirectory() || await fs.realpath(at) !== at) throw unsafe()
      return at === dir
    }
    if (at === path.dirname(at)) throw unsafe()
  }
}

export async function readLegacyCanvasFolder(dir: string, boardOnly = false): Promise<DocTexts | null> {
  if (!await assertRealAncestors(dir)) return null
  const entries = await inventory(dir, boardOnly)
  const cards = new Map<string, string>()
  let board = ''
  for (const [name, sig] of entries) {
    if (!name.endsWith('.json')) continue
    const handle = await fs.open(path.join(dir, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = await handle.stat({ bigint: true })
      if (!stat.isFile() || stamp(stat) !== sig) throw unsafe()
      const text = await handle.readFile('utf8')
      if (name === 'board.json') board = text
      else cards.set(path.basename(name, '.json'), text)
    } finally { await handle.close() }
  }
  const after = await inventory(dir, boardOnly)
  if (entries.size !== after.size || [...entries].some(([name, sig]) => after.get(name) !== sig)) throw unsafe()
  return { board, cards }
}
