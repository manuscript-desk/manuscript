import fs from 'node:fs'
import path from 'node:path'
import { readerCopy, warmReader } from '../src/lib/research/pdf-reader.ts'

const appDir = path.resolve(import.meta.dirname, '..')
const parentDir = path.dirname(appDir)
const root = process.env.MANUSCRIPT_ROOT
  ?? (fs.existsSync(path.join(parentDir, '.agents/skills/read-paper/scripts/text.py')) ? parentDir : appDir)
try {
  const copy = await readerCopy(root)
  const interpreter = await warmReader(copy, { offline: false, cwd: root, env: process.env })
  console.log(`PDF reader ready: ${interpreter}`)
} catch (error) {
  const cause = (error as { cause?: { stderr?: string } }).cause
  console.error(cause?.stderr?.trim() || (error instanceof Error ? error.message : String(error)))
  process.exit(1)
}
