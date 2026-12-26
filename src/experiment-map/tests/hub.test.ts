import fs from 'node:fs'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { boardHub, resetBoardHub } from '../server/hub.ts'
import { removeDir, tempWorkspace } from './helpers.ts'

it('rebuilds a failed hub after an incomplete legacy canvas is repaired', async () => {
  const root = tempWorkspace()
  vi.stubEnv('MANUSCRIPT_ROOT', root)
  const dir = path.join(root, 'manuscript/canvas')
  fs.mkdirSync(dir, { recursive: true })
  try {
    const failed = boardHub()
    await expect(failed.ready).rejects.toThrow()
    fs.rmdirSync(dir)
    const retry = boardHub()
    expect(retry).not.toBe(failed)
    await retry.ready
    expect(retry.chapterWatcher).toBeTypeOf('function')
    await resetBoardHub()
    expect(retry.chapterWatcher).toBeNull()
  } finally { await resetBoardHub(); vi.unstubAllEnvs(); removeDir(root) }
})
