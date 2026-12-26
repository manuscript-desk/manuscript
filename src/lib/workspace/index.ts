import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, realpathSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { branchOf, divergentCanvas, mainCheckout } from './git.ts'
import { readRegistry, replaceRegistry, writeRegistryOnce } from './registry.ts'
import { resolve, settings, storageHomes, unavailable, WorkspaceUnavailable } from './resolve.ts'
import type { Env, Facts, Unavailable } from './resolve.ts'
import { openStorage } from './storage.ts'

export { adHocStorage, asStorage, openStorage } from './storage.ts'
export type { Cache, CacheArea, State, StateArea, Storage, StorageInput, Tree } from './storage.ts'

declare const brand: unique symbol
export interface Workspace {
  readonly [brand]: true
  readonly root: string
  readonly dataDir: string
  readonly cacheDir: string
  readonly isolated: boolean
}

export type WorkspaceStatus = (Unavailable & { canChoose: boolean }) | {
  kind: 'open'; name: string; root: string; branch: string | null; isolated: boolean; canChoose: boolean
  code: { root: string; branch: string | null } | null; next: string | null
}
export type ChooseResult = { ok: true; root: string; opens: 'now' | 'at-next-start' }
  | { ok: false; detail: string }

const KEY = Symbol.for('manuscript.workspace')
const holder = globalThis as typeof globalThis & { [KEY]?: Map<string, Workspace> }
const pins = () => holder[KEY] ??= new Map()
export const resetWorkspaceCache = (): void => { pins().clear() }

export { storageHomes, WorkspaceUnavailable }
const config = (env: Env) => settings(env, storageHomes(process.platform, os.homedir()))
const codeRoot = () => {
  const cwd = realpathSync.native(/* turbopackIgnore: true */ process.cwd())
  return path.basename(cwd) === 'manuscript' && !hasThesis(cwd) && hasThesis(path.dirname(cwd)) ? path.dirname(cwd) : cwd
}
const hasThesis = (root: string) => lstatSync(path.join(root, 'thesis/main.tex'), { throwIfNoEntry: false })?.isFile() === true
type Settings = Extract<ReturnType<typeof settings>, { kind: 'settings' }>
const keyOf = (s: Settings) => JSON.stringify([s.root, s.appData, s.appCache, s.isolated])
const contains = (base: string, file: string) => {
  const relative = path.relative(base, file)
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)
}
function overlaps(a: string, b: string) {
  if (contains(a, b) || contains(b, a)) return true
  const folded = (file: string) => file.normalize('NFC').toLowerCase()
  if (!contains(folded(a), folded(b)) && !contains(folded(b), folded(a))) return false
  let ancestor = a
  while (!contains(ancestor, b) || !statSync(ancestor, { throwIfNoEntry: false })) ancestor = path.dirname(ancestor)
  const dev = statSync(ancestor).dev
  while (ancestor !== path.dirname(ancestor)) {
    const parent = path.dirname(ancestor)
    if (statSync(parent).dev !== dev) break
    const name = path.basename(ancestor)
    const variant = name.replace(/[a-z]/i, c => c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase())
    if (name !== variant) return currentSpelling(path.join(parent, variant)) === ancestor
    ancestor = parent
  }
  return false
}
const slugOf = (root: string) => path.basename(root).toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 64) || 'workspace'
const leafOf = (root: string) => `${slugOf(root)}-${createHash('sha256').update(root).digest('hex').slice(0, 12)}`

function canonicalLocation(file: string): string {
  file = path.normalize(file).replace(/\/$/, '') || '/'
  if (lstatSync(file, { throwIfNoEntry: false })) return realpathSync.native(file)
  return path.join(canonicalLocation(path.dirname(file)), path.basename(file))
}

function layout(s: Settings, root: string) {
  const implicitData = !!s.root && !s.data
  const implicitCache = !!s.root && !s.data && !s.cache
  const appData = implicitData ? path.join(root, '.manuscript/app-data') : s.appData
  const appCache = implicitCache ? path.join(root, '.manuscript/cache') : s.appCache
  const leaf = leafOf(root)
  try {
    const dataDir = canonicalLocation(path.join(appData, 'workspaces', leaf))
    const cacheDir = canonicalLocation(path.join(appCache, 'workspaces', leaf))
    if (overlaps(dataDir, cacheDir) ||
        (implicitData ? dataDir !== path.join(appData, 'workspaces', leaf) : overlaps(root, dataDir)) ||
        (implicitCache ? cacheDir !== path.join(appCache, 'workspaces', leaf) : overlaps(root, cacheDir)) ||
        (s.isolated && Object.values(s.homes).map(canonicalLocation).some(home =>
          [root, canonicalLocation(appData), canonicalLocation(appCache), dataDir, cacheDir].some(dir => overlaps(home, dir))))) throw new Error()
    return { dataDir, cacheDir, appData, implicitData }
  } catch {
    throw new WorkspaceUnavailable(unavailable('bad-setting', 'The thesis folder, data folder and cache folder must use separate locations.', root))
  }
}

export function isolatedLayout(root: string): Pick<Workspace, 'dataDir' | 'cacheDir'> {
  const s = config({ MANUSCRIPT_ROOT: root })
  if (s.kind === 'unavailable') throw new WorkspaceUnavailable(s)
  const { dataDir, cacheDir } = layout(s, realpathSync.native(root))
  return { dataDir, cacheDir }
}

function checkLegacySpelling(planRoot: string, root: string, places: ReturnType<typeof layout>) {
  const parents = path.join(places.appData, 'workspaces')
  const database = (leaf: string) => path.join(parents, leaf, 'experiment-map.sqlite')
  const present = (file: string) => !!lstatSync(file, { throwIfNoEntry: false })
  const leaf = leafOf(root)
  try {
    // Earlier stores hashed Node's JavaScript realpathSync, which keeps caller case on APFS rather than realpathSync.native.
    const previous = realpathSync(planRoot)
    const knownAlias = previous !== root && present(database(leafOf(previous)))
    const witnessed = present(path.join(root, '.manuscript/experiment-map-migrated.json'))
    const orphan = (places.implicitData || (witnessed && !present(database(leaf)))) && present(parents) &&
      readdirSync(parents).some(entry => entry !== leaf && entry.startsWith(slugOf(root) + '-') &&
        /^[a-f0-9]{12}$/.test(entry.slice(slugOf(root).length + 1)) && present(database(entry)))
    if (!knownAlias && !orphan) return
  } catch {
    throw new WorkspaceUnavailable(unavailable('storage-needs-recovery', 'The previous Experiment Map storage could not be checked.', root))
  }
  throw new WorkspaceUnavailable(unavailable('storage-needs-recovery', 'An Experiment Map database may belong to a previous spelling of this folder. Reconcile the stored board before opening it.', root))
}

function checkoutFacts(): Facts['code'] {
  const root = codeRoot()
  const { linked, main } = mainCheckout(root)
  return { root, linked, main, thesis: hasThesis(root), mainThesis: !!main && hasThesis(main), divergent: !!main && divergentCanvas(root, main) }
}

export function workspace(env: Env = process.env): Workspace {
  const s = config(env)
  if (s.kind === 'unavailable') throw new WorkspaceUnavailable(s)
  const key = keyOf(s)
  const known = pins().get(key)
  if (known) return known
  for (;;) {
    const plan = resolve({ settings: s, get registry() { return readRegistry(s.appData) }, get code() { return checkoutFacts() } })
    if (plan.kind === 'unavailable') throw new WorkspaceUnavailable(plan)
    let root: string
    try {
      root = realpathSync.native(plan.root)
      if (!statSync(root).isDirectory() || (plan.kind !== 'explicit' && !hasThesis(root))) throw new Error()
    } catch {
      throw new WorkspaceUnavailable(unavailable('folder-missing', 'The selected thesis folder is unavailable. Choose its current location.', plan.root))
    }
    const places = layout(s, root)
    checkLegacySpelling(plan.root, root, places)
    if (plan.kind === 'adopt' && writeRegistryOnce(plan.appData, { root, how: plan.how }) === 'exists') continue
    const ws = Object.freeze({ root, dataDir: places.dataDir, cacheDir: places.cacheDir, isolated: s.isolated }) as Workspace
    pins().set(key, ws)
    return ws
  }
}

export function workspaceStatus(env: Env = process.env): WorkspaceStatus {
  const s = config(env)
  const canChoose = s.kind === 'settings' && s.root === undefined
  try {
    const ws = workspace(env)
    const code = codeRoot()
    const saved = canChoose ? readRegistry(s.appData) : null
    return { kind: 'open', root: ws.root, name: path.basename(ws.root), branch: branchOf(ws.root), isolated: ws.isolated,
      canChoose, code: code === ws.root ? null : { root: code, branch: branchOf(code) },
      next: saved?.kind === 'chosen' && currentSpelling(saved.root) !== ws.root ? saved.root : null }
  } catch (error) {
    const status = error instanceof WorkspaceUnavailable ? error.status : unavailable('folder-missing', 'The workspace could not be opened.')
    return { ...status, canChoose }
  }
}

function currentSpelling(root: string) {
  try { return realpathSync.native(root) } catch { return root }
}

export function chooseWorkspace(root: string, env: Env = process.env): ChooseResult {
  const s = config(env)
  if (s.kind === 'unavailable') return { ok: false, detail: s.detail }
  if (s.root) return { ok: false, detail: 'Unset MANUSCRIPT_ROOT to choose a workspace.' }
  if (!path.isAbsolute(root)) return { ok: false, detail: 'Enter an absolute folder path.' }
  const spelling = root
  try {
    root = realpathSync.native(root)
    if (!hasThesis(root)) return { ok: false, detail: 'Choose the folder containing thesis/main.tex.' }
  } catch { return { ok: false, detail: 'The thesis folder is unavailable.' } }
  try { checkLegacySpelling(spelling, root, layout(s, root)) }
  catch (error) { return { ok: false, detail: error instanceof WorkspaceUnavailable ? error.status.detail : 'The workspace storage could not be checked.' } }
  try { replaceRegistry(s.appData, { root, how: 'author' }) }
  catch { return { ok: false, detail: 'The workspace choice could not be saved.' } }
  const current = pins().get(keyOf(s))
  return { ok: true, root, opens: current && current.root !== root ? 'at-next-start' : 'now' }
}

export const workspaceStorage = () => openStorage(workspace())
