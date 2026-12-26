import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { chooseWorkspace, resetWorkspaceCache, storageHomes, workspace, workspaceStatus } from './index.ts'
import { branchOf } from './git.ts'
import { readRegistry, writeRegistryOnce } from './registry.ts'
import { resolve, settings, type Facts } from './resolve.ts'

let temp: string, main: string, linked: string, data: string
const env = () => ({ MANUSCRIPT_DATA_DIR: data, NODE_ENV: 'test' })
function thesis(root: string) {
  fs.mkdirSync(path.join(root, 'thesis'), { recursive: true })
  fs.writeFileSync(path.join(root, 'thesis/main.tex'), '')
}
beforeEach(() => {
  temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-')))
  main = path.join(temp, 'main'); linked = path.join(temp, 'linked'); data = path.join(temp, 'data')
  thesis(main); thesis(linked)
  vi.spyOn(process, 'cwd').mockReturnValue(linked)
})
afterEach(() => { resetWorkspaceCache(); vi.restoreAllMocks(); fs.rmSync(temp, { recursive: true, force: true }) })

it('uses platform homes and keeps a cache-only launch unisolated', () => {
  const home = path.join(temp, 'home')
  vi.spyOn(os, 'homedir').mockReturnValue(home)
  expect(storageHomes('darwin', home)).toEqual({ data: path.join(home, 'Library/Application Support/Manuscript'), cache: path.join(home, 'Library/Caches/Manuscript') })
  expect(storageHomes('linux', home)).toEqual({ data: path.join(home, '.local/share/manuscript'), cache: path.join(home, '.cache/manuscript') })
  const homes = storageHomes(process.platform, home)
  const normal = workspace({})
  expect(normal.isolated).toBe(false)
  expect(normal.dataDir).toBe(path.join(homes.data, 'workspaces', path.basename(normal.dataDir)))
  expect(normal.cacheDir).toBe(path.join(homes.cache, 'workspaces', path.basename(normal.dataDir)))
  const alternate = workspace({ MANUSCRIPT_CACHE_DIR: path.join(temp, 'alternate') })
  expect(alternate).toMatchObject({ dataDir: normal.dataDir, isolated: false })
  expect(alternate.cacheDir).not.toBe(normal.cacheDir)
  expect(workspaceStatus({ MANUSCRIPT_CACHE_DIR: alternate.cacheDir, NODE_ENV: 'test' })).toMatchObject({ reason: 'test-needs-root' })
})

it('keeps cache and data paired across override combinations', () => {
  const cache = path.join(temp, 'cache')
  const explicit = { MANUSCRIPT_ROOT: main }
  const isolated = workspace(explicit)
  const leaf = path.basename(isolated.dataDir)
  expect(isolated.cacheDir).toBe(path.join(main, '.manuscript/cache/workspaces', leaf))
  expect(workspace({ ...explicit, MANUSCRIPT_CACHE_DIR: cache })).toMatchObject({
    dataDir: isolated.dataDir, cacheDir: path.join(cache, 'workspaces', leaf), isolated: true,
  })
  expect(workspace({ ...explicit, ...env() })).toMatchObject({
    dataDir: path.join(data, 'workspaces', leaf), cacheDir: path.join(data, 'cache/workspaces', leaf), isolated: true,
  })
  expect(workspace({ ...explicit, ...env(), MANUSCRIPT_CACHE_DIR: cache }).cacheDir).toBe(path.join(cache, 'workspaces', leaf))
  expect(workspace(env()).cacheDir).toMatch(/^.*\/data\/cache\/workspaces\/linked-/)
  expect(workspace({ ...env(), MANUSCRIPT_CACHE_DIR: cache }).cacheDir).toMatch(/^.*\/cache\/workspaces\/linked-/)
})

it('rejects overlap, symlink aliases and isolated use of platform homes before making directories', () => {
  const home = path.join(temp, 'home')
  vi.spyOn(os, 'homedir').mockReturnValue(home)
  const homes = storageHomes(process.platform, home)
  fs.mkdirSync(homes.cache, { recursive: true })
  const alias = path.join(temp, 'cache-alias')
  fs.symlinkSync(homes.cache, alias)
  const selection = { MANUSCRIPT_ROOT: main }
  for (const overrides of [
    { MANUSCRIPT_DATA_DIR: main }, { MANUSCRIPT_CACHE_DIR: path.join(main, 'cache') },
    { MANUSCRIPT_DATA_DIR: data, MANUSCRIPT_CACHE_DIR: data },
    { MANUSCRIPT_DATA_DIR: homes.data }, { MANUSCRIPT_CACHE_DIR: alias },
  ]) expect(workspaceStatus({ ...selection, ...overrides })).toMatchObject({ reason: 'bad-setting' })
  fs.symlinkSync(linked, path.join(main, '.manuscript'))
  expect(workspaceStatus(selection)).toMatchObject({ reason: 'bad-setting' })
  expect(fs.readdirSync(homes.cache)).toEqual([])
})

it('canonicalises APFS spellings and refuses ambiguous Phase 1 databases', ({ skip }) => {
  const alias = path.join(temp, 'MAIN')
  if (!fs.existsSync(alias)) skip('Needs a case-insensitive volume')
  expect(fs.realpathSync.native(alias)).toBe(main)
  expect(fs.realpathSync(alias)).toBe(alias)
  const current = workspace({ MANUSCRIPT_ROOT: main })
  expect(workspace({ MANUSCRIPT_ROOT: alias })).toEqual(current)
  expect(workspaceStatus({ MANUSCRIPT_ROOT: main, MANUSCRIPT_DATA_DIR: data, MANUSCRIPT_CACHE_DIR: data.toUpperCase() }))
    .toMatchObject({ reason: 'bad-setting' })
  const legacy = path.join(path.dirname(current.dataDir), `main-${createHash('sha256').update(alias).digest('hex').slice(0, 12)}`, 'experiment-map.sqlite')
  fs.mkdirSync(path.dirname(legacy), { recursive: true })
  fs.writeFileSync(legacy, 'previous database')
  resetWorkspaceCache()
  expect(workspaceStatus({ MANUSCRIPT_ROOT: alias })).toMatchObject({ reason: 'storage-needs-recovery' })
  expect(fs.existsSync(current.dataDir)).toBe(false)
  fs.writeFileSync(path.join(main, '.manuscript/experiment-map-migrated.json'), '{"format":1}')
  expect(workspaceStatus({ MANUSCRIPT_ROOT: main })).toMatchObject({ reason: 'storage-needs-recovery' })
  fs.mkdirSync(current.dataDir)
  fs.writeFileSync(path.join(current.dataDir, 'experiment-map.sqlite'), 'canonical database')
  expect(workspaceStatus({ MANUSCRIPT_ROOT: alias })).toMatchObject({ reason: 'storage-needs-recovery' })
  expect(workspaceStatus({ MANUSCRIPT_ROOT: main })).toMatchObject({ reason: 'storage-needs-recovery' })
  expect(fs.readFileSync(legacy, 'utf8')).toBe('previous database')
})

it('keeps distinct case-sensitive roots separate', ({ skip }) => {
  const other = path.join(temp, 'MAIN')
  if (fs.existsSync(other)) skip('Needs a case-sensitive volume')
  thesis(other)
  expect(workspace({ MANUSCRIPT_ROOT: main, MANUSCRIPT_DATA_DIR: data }).dataDir)
    .not.toBe(workspace({ MANUSCRIPT_ROOT: other, MANUSCRIPT_DATA_DIR: data }).dataDir)
})

it('refuses obsolete and relative settings before looking for a workspace', () => {
  for (const [vars, reason] of [
    [{ CANVAS_DIR: '', MANUSCRIPT_ROOT: main }, 'retired-setting'],
    [{ MANUSCRIPT_ROOT: 'relative' }, 'bad-setting'],
    [{ MANUSCRIPT_DATA_DIR: '' }, 'bad-setting'],
    [{ MANUSCRIPT_ROOT: main + '/..' }, 'bad-setting'],
    [{ MANUSCRIPT_DATA_DIR: data + '/../data' }, 'bad-setting'],
    [{ MANUSCRIPT_CACHE_DIR: data + '/..' }, 'bad-setting'],
    [{ MANUSCRIPT_CACHE_DIR: data + '\0' }, 'bad-setting'],
    [{ NODE_ENV: 'test' }, 'test-needs-root'],
    [{ VITEST: 'true' }, 'test-needs-root'],
    [{ VITEST_WORKER_ID: '1' }, 'test-needs-root'],
  ] as const) expect(workspaceStatus(vars)).toMatchObject({ kind: 'unavailable', reason })
  expect(fs.existsSync(data)).toBe(false)
})

it('keeps explicit roots isolated, canonical and independent of damaged registries', () => {
  const alias = path.join(temp, 'alias')
  fs.symlinkSync(main, alias)
  const ws = workspace({ MANUSCRIPT_ROOT: alias })
  expect(ws).toMatchObject({ root: main, isolated: true })
  expect(ws.dataDir).toMatch(new RegExp('^' + main + '/.manuscript/app-data/workspaces/main-[a-f0-9]{12}$'))
  fs.mkdirSync(data); fs.writeFileSync(path.join(data, 'workspace.json'), 'broken')
  expect(workspace({ ...env(), MANUSCRIPT_ROOT: main }).dataDir.startsWith(data + '/')).toBe(true)
  expect(chooseWorkspace(linked, { MANUSCRIPT_ROOT: main }).ok).toBe(false)
})

it('surfaces a damaged registry or missing chosen root without adopting the checkout', () => {
  fs.mkdirSync(data)
  for (const value of ['{', '{"root":"relative"}']) {
    fs.writeFileSync(path.join(data, 'workspace.json'), value)
    expect(workspaceStatus(env())).toMatchObject({ reason: 'registry-damaged' })
  }
  expect(chooseWorkspace(main, env()).ok).toBe(true)
  fs.rmSync(main, { recursive: true })
  expect(workspaceStatus(env())).toMatchObject({ reason: 'folder-missing', root: main })
})

it('saves a choice atomically for next launch and keeps the current process pinned', () => {
  expect(workspace(env()).root).toBe(linked)
  expect(chooseWorkspace('relative', env()).ok).toBe(false)
  expect(chooseWorkspace(data, env()).ok).toBe(false)
  expect(chooseWorkspace(main, env())).toMatchObject({ opens: 'at-next-start' })
  expect(workspaceStatus(env())).toMatchObject({ root: linked, next: main })
  resetWorkspaceCache()
  expect(workspaceStatus(env())).toMatchObject({ root: main, next: null, code: { root: linked } })
})

function linkCheckout() {
  const git = path.join(main, '.git/worktrees/linked')
  fs.mkdirSync(git, { recursive: true })
  fs.writeFileSync(path.join(git, 'commondir'), '../..')
  fs.writeFileSync(path.join(git, 'HEAD'), 'ref: refs/heads/feature/storage')
  fs.writeFileSync(path.join(main, '.git/HEAD'), 'a'.repeat(40))
  fs.writeFileSync(path.join(linked, '.git'), 'gitdir: ../main/.git/worktrees/linked')
}
it('adopts the main thesis when only main has extra cards and reports both Git heads', () => {
  linkCheckout()
  fs.mkdirSync(path.join(main, 'manuscript/canvas/cards'), { recursive: true })
  fs.writeFileSync(path.join(main, 'manuscript/canvas/cards/local.json'), '{}')
  expect(workspaceStatus(env())).toMatchObject({ root: main, branch: 'a'.repeat(12), code: { root: linked, branch: 'feature/storage' } })
  expect(branchOf(temp)).toBeNull()
})
it('refuses divergent linked data, an unresolved gitdir, or a main checkout with no thesis', () => {
  linkCheckout()
  const cards = path.join(linked, 'manuscript/canvas/cards')
  fs.mkdirSync(cards, { recursive: true }); fs.writeFileSync(path.join(cards, 'local.json'), '{}')
  expect(workspaceStatus(env())).toMatchObject({ reason: 'nothing-chosen' })
  fs.rmSync(cards, { recursive: true }); fs.unlinkSync(path.join(main, 'thesis/main.tex'))
  expect(workspaceStatus(env())).toMatchObject({ reason: 'nothing-chosen' })
  fs.writeFileSync(path.join(linked, '.git'), 'unknown')
  expect(workspaceStatus(env())).toMatchObject({ reason: 'nothing-chosen' })
  expect(readRegistry(data)).toEqual({ kind: 'none' })
})
it('does not adopt a checkout without a thesis marker', () => {
  const facts: Facts = { settings: settings({}, { data, cache: path.join(temp, "cache") }), registry: { kind: 'none' }, code: { root: main, main: null, linked: false, thesis: false, mainThesis: false, divergent: false } }
  expect(resolve(facts)).toMatchObject({ reason: 'nothing-chosen' })
})

it('falls cleanly into nothing-chosen when run from a standalone manuscript folder without a sibling thesis', () => {
  const standalone = path.join(temp, 'standalone', 'manuscript')
  fs.mkdirSync(standalone, { recursive: true })
  vi.spyOn(process, 'cwd').mockReturnValue(standalone)
  expect(workspaceStatus(env())).toMatchObject({ kind: 'unavailable', reason: 'nothing-chosen' })
})

it('elects one complete registry across concurrent processes', async () => {
  const program = `import {writeRegistryOnce} from ${JSON.stringify(new URL('./registry.ts', import.meta.url).href)};
    console.log(writeRegistryOnce(process.argv[1], {root: process.argv[2], how: 'code-checkout'}))`
  const writes = await Promise.all([main, linked, main, linked].map(root => promisify(execFile)(process.execPath, ['--input-type=module', '-e', program, data, root])))
  expect(writes.filter(r => r.stdout.trim() === 'written')).toHaveLength(1)
  const winner = readRegistry(data)
  expect([main, linked]).toContain(winner.kind === 'chosen' && winner.root)
  expect(writeRegistryOnce(data, { root: temp, how: 'author' })).toBe('exists')
  expect(readRegistry(data)).toEqual(winner)
  expect(fs.readdirSync(data)).toEqual(['workspace.json'])
})
