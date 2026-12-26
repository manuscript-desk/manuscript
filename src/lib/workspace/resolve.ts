import path from 'node:path'
import type { RegistryRead } from './registry.ts'

export type Env = Readonly<Record<string, string | undefined>>
export type Reason = 'retired-setting' | 'bad-setting' | 'test-needs-root' | 'registry-damaged' | 'folder-missing' | 'nothing-chosen'
  | 'storage-busy' | 'storage-needs-recovery'
export type Unavailable = { kind: 'unavailable'; reason: Reason; detail: string; root: string | null }
const UNAVAILABLE = Symbol.for('manuscript.workspace-unavailable')
export class WorkspaceUnavailable extends Error {
  readonly [UNAVAILABLE] = true
  readonly status: Unavailable
  constructor(status: Unavailable) { super(status.detail); this.status = status }
  static [Symbol.hasInstance](value: unknown): value is WorkspaceUnavailable {
    return value instanceof Error && (value as { [UNAVAILABLE]?: unknown })[UNAVAILABLE] === true
  }
}

export type Plan =
  | { kind: 'explicit' | 'chosen'; root: string; appData: string }
  | { kind: 'adopt'; root: string; appData: string; how: 'main-checkout' | 'code-checkout' }
  | Unavailable

export const unavailable = (reason: Reason, detail: string, root: string | null = null): Unavailable => ({ kind: 'unavailable', reason, detail, root })

export function storageHomes(platform: NodeJS.Platform, home: string) {
  return platform === 'darwin'
    ? { data: path.join(home, 'Library/Application Support/Manuscript'), cache: path.join(home, 'Library/Caches/Manuscript') }
    : { data: path.join(home, '.local/share/manuscript'), cache: path.join(home, '.cache/manuscript') }
}

export function settings(env: Env, homes: ReturnType<typeof storageHomes>) {
  if (env.CANVAS_DIR !== undefined) return unavailable('retired-setting', 'CANVAS_DIR is retired. Set MANUSCRIPT_ROOT to a separate thesis folder.')
  const { MANUSCRIPT_ROOT: root, MANUSCRIPT_DATA_DIR: data, MANUSCRIPT_CACHE_DIR: cache } = env
  if ([root, data, cache].some(p => p !== undefined && (!path.isAbsolute(p) || p.includes('\0') || p.split(path.sep).includes('..'))))
    return unavailable('bad-setting', 'Workspace settings must be absolute paths without NUL or parent segments.')
  if (root === undefined && data === undefined && (env.VITEST || env.VITEST_WORKER_ID || env.NODE_ENV === 'test'))
    return unavailable('test-needs-root', 'Tests need an isolated MANUSCRIPT_ROOT or MANUSCRIPT_DATA_DIR.')
  return { kind: 'settings' as const, root, data, cache, homes, isolated: root !== undefined || data !== undefined,
    appData: data ?? (root ? path.join(root, '.manuscript/app-data') : homes.data),
    appCache: cache ?? (data ? path.join(data, 'cache') : root ? path.join(root, '.manuscript/cache') : homes.cache) }
}

export interface Facts {
  settings: ReturnType<typeof settings>
  registry: RegistryRead
  code: { root: string; thesis: boolean; linked: boolean; main: string | null; mainThesis: boolean; divergent: boolean }
}

export function resolve(facts: Facts): Plan {
  const s = facts.settings
  if (s.kind === 'unavailable') return s
  if (s.root) return { kind: 'explicit', root: s.root, appData: s.appData }
  const saved = facts.registry
  if (saved.kind === 'damaged') return unavailable('registry-damaged', 'The workspace registry is damaged. Choose a thesis folder to replace it.')
  if (saved.kind === 'chosen') return { kind: 'chosen', root: saved.root, appData: s.appData }
  const code = facts.code
  if (code.linked) {
    if (code.main && code.mainThesis && !code.divergent) return { kind: 'adopt', root: code.main, appData: s.appData, how: 'main-checkout' }
    return unavailable('nothing-chosen', 'Choose a thesis folder. This linked checkout cannot safely adopt the main checkout.', code.root)
  }
  return code.thesis ? { kind: 'adopt', root: code.root, appData: s.appData, how: 'code-checkout' }
    : unavailable('nothing-chosen', 'Choose the folder containing thesis/main.tex.')
}
