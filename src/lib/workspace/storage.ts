import { realpathSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { BackupOwner } from './owner.ts'
import type { Workspace } from './index.ts'
import { ensureOperationalReady } from './cutover.ts'
import { directory } from './cutover-files.ts'
import { STORAGE_BINDING_DIR } from './names.ts'

declare const brand: unique symbol
export type StateArea = 'backup' | 'runs' | 'sessions' | 'threads' | 'research/evidence' | 'history.git'
export type CacheArea = 'latex/out' | 'latex/builds' | 'latex/tmp' | 'figure-previews' | 'figures/tmp' | 'bibliography/tmp'

export interface Tree {
  readonly root: string
  readonly lock: string
  readonly lockBreaker: string
  readonly experimentMapWitness: string
  readonly binding: string
  ensure(): Promise<void>
}

export interface State {
  readonly base: string
  dir(area: StateArea): string
  readonly verifiedOwner?: () => Promise<BackupOwner>
  ensure(access?: 'read' | 'write'): Promise<void>
}

export interface Cache {
  readonly base: string
  dir(area: CacheArea): string
  ensure(area?: CacheArea): Promise<void>
}

export interface Storage {
  readonly [brand]: true
  readonly root: string
  readonly dataDir: string
  readonly cacheDir: string
  readonly key: string
  readonly tree: Tree
  readonly state: State
  readonly cache: Cache
}

async function ensureLegacy(base: string) {
  await fs.mkdir(base, { recursive: true })
  await fs.writeFile(path.join(base, '.gitignore'), '*\n', { flag: 'wx' }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'EEXIST') throw error
  })
}

function storage(root: string, dataDir: string, cacheDir: string, ws?: Workspace): Storage {
  const legacy = path.join(root, '.manuscript')
  const ensure = () => ensureLegacy(legacy)
  const lock = path.join(legacy, 'lock.json')
  const tree: Tree = Object.freeze({ root, lock, lockBreaker: lock + '.break', ensure,
    experimentMapWitness: path.join(legacy, 'experiment-map-migrated.json'),
    binding: path.join(root, STORAGE_BINDING_DIR, 'binding.json') })
  const state: State = Object.freeze({ base: dataDir, verifiedOwner: ws ? () => ensureOperationalReady(ws) : undefined, dir: (area: StateArea) => path.join(dataDir, area),
    ensure: (access: 'read' | 'write' = 'write') => ws ? ensureOperationalReady(ws).then(() => {}) : access === 'read' ? Promise.resolve() : ensure() })
  const relativeCache = path.relative(root, cacheDir)
  const cacheInTree = relativeCache !== '..' && !relativeCache.startsWith('..' + path.sep) && !path.isAbsolute(relativeCache)
  const cache: Cache = Object.freeze({
    base: cacheDir,
    dir: (area: CacheArea) => path.join(cacheDir, area),
    async ensure(area?: CacheArea) {
      const dir = area ? path.join(cacheDir, area) : cacheDir
      if (ws) {
        await directory(dir, true)
        if (cacheInTree) await ensure()
      } else {
        await ensure()
        if (area) await fs.mkdir(dir, { recursive: true, mode: 0o700 })
      }
    },
  })
  return Object.freeze({ root, dataDir, cacheDir, key: JSON.stringify([root, dataDir, cacheDir]), tree, state, cache }) as Storage
}

export function openStorage(ws: Workspace): Storage {
  return storage(ws.root, ws.dataDir, ws.cacheDir, ws)
}

export function adHocStorage(root: string): Storage {
  try { root = realpathSync.native(root) } catch (error) {
    if (!['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
    root = path.resolve(root)
  }
  const legacy = path.join(root, '.manuscript')
  return storage(root, legacy, legacy)
}

export type StorageInput = Storage | string
export const asStorage = (input: StorageInput): Storage => typeof input === 'string' ? adHocStorage(input) : input
