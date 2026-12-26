import type { DatabaseSync } from 'node:sqlite'
import type { DocTexts } from './docs.ts'

const APPLICATION = 0x4D534350
const SCHEMA = `
CREATE TABLE head (
  one INTEGER PRIMARY KEY CHECK (one = 1),
  generation INTEGER NOT NULL CHECK (generation >= 0),
  rev TEXT NOT NULL CHECK (length(rev) = 64 AND rev NOT GLOB '*[^a-f0-9]*'),
  board TEXT NOT NULL CHECK (json_valid(board)),
  origin TEXT NOT NULL CHECK (json_valid(origin))
) STRICT;
CREATE TABLE cards (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 64 AND id NOT GLOB '*[^a-z0-9-]*' AND id NOT LIKE '-%' AND id NOT LIKE '%-'),
  body TEXT NOT NULL CHECK (json_valid(body) AND json_type(body, '$.id') IS 'text' AND json_extract(body, '$.id') = id)
) STRICT, WITHOUT ROWID;
PRAGMA application_id = ${APPLICATION};
PRAGMA user_version = 1;`

export interface Stamp { generation: number; rev: string }
type Head = Stamp & { board: string }
export function busy(error: unknown): boolean {
  const code = (error as { errcode?: number })?.errcode ?? 0
  return (code & 255) === 5 || (code & 255) === 6
}

function transaction<T>(db: DatabaseSync, begin: string, fn: () => T): T {
  db.exec(begin)
  try {
    const value = fn()
    db.exec('COMMIT')
    return value
  } catch (error) { db.exec('ROLLBACK'); throw error }
}

export function openDb(file: string) {
  const sqlite = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite') | undefined
  if (!sqlite) throw new Error('This Node.js version does not support Experiment Map storage.')
  const db = new sqlite.DatabaseSync(file)
  try {
    db.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;')
    const version = () => {
      const v = db.prepare('SELECT user_version AS v, application_id AS app, (SELECT count(*) FROM sqlite_schema) AS objects FROM pragma_user_version, pragma_application_id').get()!
      if (Number(v.v) > 1) throw new Error('The Experiment Map database needs a newer version of Manuscript.')
      if (!(v.v === 1 && v.app === APPLICATION || v.v === 0 && v.app === 0 && v.objects === 0))
        throw new Error('Unrecognised Experiment Map database.')
      return v.v
    }
    version()
    if (db.prepare('PRAGMA journal_mode = WAL').get()?.journal_mode !== 'wal') throw new Error('Experiment Map storage requires SQLite WAL.')
    db.exec('PRAGMA synchronous = FULL')
    if (version() === 0) transaction(db, 'BEGIN IMMEDIATE', () => { if (version() === 0) db.exec(SCHEMA) })
    const head = db.prepare('SELECT generation, rev, board FROM head WHERE one = 1')
    const getStamp = db.prepare('SELECT generation, rev FROM head WHERE one = 1')
    const versionQuery = db.prepare('PRAGMA data_version')
    const dataVersion = () => Number(versionQuery.get()!.data_version)
    const cards = db.prepare('SELECT id, body FROM cards ORDER BY id')
    const upsert = db.prepare('INSERT INTO cards(id, body) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET body = excluded.body')
    const update = db.prepare('UPDATE head SET generation = generation + 1, rev = ?, board = coalesce(?, board) WHERE one = 1 AND generation = ? AND rev = ?')
    return {
      stamp: () => getStamp.get() as Stamp | undefined,
      docs: () => transaction(db, 'BEGIN', () => {
        const h = head.get() as Head | undefined
        return h && { ...h, dataVersion: dataVersion(), cards: new Map(cards.all().map(row => [String(row.id), String(row.body)])) }
      }),
      initialise(docs: DocTexts, rev: string, origin: object, recovery: boolean) {
        return transaction(db, 'BEGIN IMMEDIATE', () => {
          if (getStamp.get()) return false
          if (recovery) db.exec('DELETE FROM cards')
          else if (db.prepare('SELECT 1 FROM cards LIMIT 1').get()) throw new Error('The Experiment Map has cards without a board.')
          db.prepare('INSERT INTO head VALUES (1, 0, ?, ?, ?)').run(rev, docs.board, JSON.stringify(origin))
          for (const [id, body] of docs.cards) upsert.run(id, body)
          return true
        })
      },
      swap(baseGen: number, baseRev: string, nextRev: string, board: string | null, changes: ReadonlyMap<string, string>, version: number) {
        return transaction(db, 'BEGIN IMMEDIATE', () => {
          if (dataVersion() !== version) return false
          if (!update.run(nextRev, board, baseGen, baseRev).changes) return false
          for (const [id, body] of changes) upsert.run(id, body)
          return true
        })
      },
      dataVersion,
      close() { try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)') } finally { db.close() } },
    }
  } catch (error) { db.close(); throw error }
}
