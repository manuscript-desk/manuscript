import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { external } from '../../experiment-map/canvas/test-helpers'
import { removeDir, tempWorkspace, testMap } from '../../experiment-map/tests/helpers'
import { runBackupPass } from './folder'
import { parseBackupPath } from './model'
import { workspace } from '../workspace'

it('seals every exported document under a recognised path and restores that exact board from Latest', async () => {
  const root = tempWorkspace(), restored = tempWorkspace(), targetRoot = tempWorkspace()
  try {
    const map = testMap(root)
    const commit = await map.commit([
      { op: 'add-card', card: { id: 'planned-1', title: 'Planned', lane: 'other' } },
      { op: 'record-external', card: external },
    ], 'agent')
    expect(commit.ok).toBe(true)
    const parent = path.join(targetRoot, 'drive')
    expect(await runBackupPass({ workspace: workspace({ MANUSCRIPT_ROOT: root }), target: { kind: 'folder', cloud: false, parent } })).toMatchObject({ kind: 'ready' })
    const [lane] = fs.readdirSync(parent)
    const latest = path.join(parent, lane, 'Latest')
    const files = await map.exportFiles()
    expect(files).toHaveLength(3)
    for (const file of files) {
      const relative = 'manuscript/canvas/' + file.path
      expect(parseBackupPath(relative)).toBe(relative)
      expect(fs.readFileSync(path.join(latest, relative), 'utf8')).toBe(file.text)
    }
    expect(await testMap(restored).restore({ kind: 'folder', dir: path.join(latest, 'manuscript/canvas') })).toEqual(await map.read())
  } finally { for (const dir of [root, restored, targetRoot]) removeDir(dir) }
})
