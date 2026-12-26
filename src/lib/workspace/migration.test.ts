import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { GET } from '@/app/api/history/route'
import { evidenceStore } from '@/lib/research/evidence-store'
import { adHocStorage, isolatedLayout, openStorage, workspace } from './index.ts'

let tmp: string, root: string
beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'migrate-journals-')))
  root = path.join(tmp, 'repo')
  await fs.mkdir(root)
  vi.stubEnv('MANUSCRIPT_ROOT', root)
  vi.stubEnv('MANUSCRIPT_DATA_DIR', path.join(tmp, 'data'))
})
afterEach(async () => { vi.unstubAllEnvs(); vi.restoreAllMocks(); await fs.rm(tmp, { recursive: true, force: true }) })

it('migrates legacy research evidence into the split store without modifying the legacy folder', async () => {
  const old = adHocStorage(root)
  const current = openStorage(workspace())
  const key = 'f'.repeat(64)
  await evidenceStore(old).put('pdf', key, { state: 'same-paper' })
  expect(await evidenceStore(current).get('pdf', key)).toEqual({ state: 'same-paper' })
})

it.each(['writer', 'store'])('returns HTTP 503 on live %s loss', async lost => {
  const storage = openStorage(workspace())
  await storage.state.ensure()
  const read = () => GET(new Request('http://localhost/api/history', { headers: { host: 'localhost' } }))
  expect((await read()).status).toBe(200)
  const file = lost === 'store' ? storage.dataDir : path.join(storage.state.dir('backup'), 'writer.json')
  await fs.rm(file, { recursive: true })
  const response = await read()
  expect(response.status).toBe(503)
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(await response.json()).toMatchObject({ code: 'workspace-unavailable', reason: 'storage-needs-recovery' })
  await expect(evidenceStore(storage).put('pdf', 'b'.repeat(64), { state: 'same-paper' })).rejects.toMatchObject({ status: { reason: 'storage-needs-recovery' } })
  await expect(fs.stat(file)).rejects.toHaveProperty('code', 'ENOENT')
})

it.each(['research', 'research/evidence'])('refuses a linked %s folder in a running split store', async area => {
  const storage = openStorage(workspace())
  await storage.state.ensure()
  const external = path.join(tmp, 'external')
  const link = path.join(storage.dataDir, area)
  await fs.mkdir(external)
  await fs.mkdir(path.dirname(link), { recursive: true })
  await fs.symlink(external, link)
  const store = evidenceStore(storage)
  expect(await store.keys()).toBeNull()
  await expect(store.put('pdf', 'a'.repeat(64), { state: 'no-text' })).rejects.toThrow('workspace evidence folder')
  expect(await fs.readdir(external)).toEqual([])
})

it('projects an isolated clone without bootstrapping and writes only inside it', async () => {
  const home = path.join(tmp, 'home-' + randomUUID())
  vi.spyOn(os, 'homedir').mockReturnValue(home)
  const layout = isolatedLayout(root)
  expect(await fs.readdir(root)).toEqual([])
  const storage = openStorage(workspace({ MANUSCRIPT_ROOT: root }))
  expect(storage).toMatchObject(layout)
  const key = 'e'.repeat(64)
  await evidenceStore(storage).put('pdf', key, { state: 'same-paper' })
  expect(path.relative(root, layout.dataDir)).toMatch(/^\.manuscript\/app-data\/workspaces\//)
  expect(path.relative(root, layout.cacheDir)).toMatch(/^\.manuscript\/cache\/workspaces\//)
  expect(await evidenceStore(storage).get('pdf', key)).toEqual({ state: 'same-paper' })
  await expect(fs.stat(home)).rejects.toHaveProperty('code', 'ENOENT')
})
