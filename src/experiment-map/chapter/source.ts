import { createHash } from 'node:crypto'
import { constants, existsSync, lstatSync, realpathSync, watch } from 'node:fs'
import type { FSWatcher } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { chapterLanes } from './lanes.ts'
import { CHAPTER_PATH, figureIndex, hasExperimentMapSection, parseChapter } from './parse.ts'
import type { ChapterIndex, ChapterSnapshot } from './types.ts'

export const MAX_TEX_BYTES = 2 * 1024 * 1024
const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT'
const retryable = (e: unknown) => missing(e) || (e instanceof Error && e.message === 'Thesis source changed while reading')
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const cache = new Map<string, { stamp: string; chapter: ChapterSnapshot }>()
type TexFile = { file: string; dev: number; ino: number; size: number; mtimeMs: number; ctimeMs: number }

async function readBoundedHandle(handle: fs.FileHandle, limit: number, tooLarge: () => Error): Promise<string> {
  const chunks: Buffer[] = []
  let total = 0
  const buf = Buffer.allocUnsafe(64 * 1024)
  for (;;) {
    const { bytesRead } = await handle.read(buf, 0, buf.length, null)
    if (bytesRead === 0) break
    total += bytesRead
    if (total > limit) throw tooLarge()
    chunks.push(Buffer.from(buf.subarray(0, bytesRead)))
  }
  return Buffer.concat(chunks, total).toString('utf8')
}

async function texFiles(root: string): Promise<TexFile[]> {
  const files: TexFile[] = []
  const thesis = path.join(root, 'thesis')
  async function visit(dir: string) {
    if (await fs.realpath(dir) !== dir) throw new Error('Thesis directory is a symbolic link')
    for (const e of await fs.readdir(dir, { withFileTypes: true })) {
      if (dir === thesis && e.name.startsWith('build')) continue
      const file = path.join(dir, e.name)
      if (e.isSymbolicLink()) {
        if (dir === path.join(root, 'thesis/plans') || file === path.join(root, CHAPTER_PATH) || file === path.join(root, 'thesis/plans')) {
          throw new Error('Chapter source is a symbolic link')
        }
      } else if (e.isDirectory()) await visit(file)
      else if (e.isFile() && e.name.endsWith('.tex')) {
        const stat = await fs.lstat(file).catch((err) => { if (missing(err)) return null; throw err })
        if (stat?.isFile()) files.push({ file, dev: stat.dev, ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs })
      }
    }
  }
  if (await fs.lstat(thesis).catch((e) => { if (!missing(e)) throw e; return null })) await visit(thesis)
  return files.sort((a, b) => a.file.localeCompare(b.file))
}

async function readChapterOnce(root: string): Promise<ChapterSnapshot> {
  const files = await texFiles(root)
  const stamp = JSON.stringify(files)
  const known = cache.get(root)
  if (known?.stamp === stamp) return known.chapter
  const sources = new Map<string, string>()
  for (const info of files) {
    const handle = await fs.open(info.file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = await handle.stat()
      if (!stat.isFile() || stat.dev !== info.dev || stat.ino !== info.ino || await fs.realpath(info.file) !== info.file)
        throw new Error('Thesis source changed while reading')
      const rel = path.relative(root, info.file).split(path.sep).join('/')
      const tooLarge = () => new Error(`Thesis source ${rel} exceeds the ${MAX_TEX_BYTES}-byte size limit`)
      if (stat.size > MAX_TEX_BYTES) throw tooLarge()
      sources.set(info.file, await readBoundedHandle(handle, MAX_TEX_BYTES, tooLarge))
    } finally {
      await handle.close()
    }
  }
  const plansDir = path.join(root, 'thesis/plans') + path.sep
  const defaultFile = path.join(root, CHAPTER_PATH)
  let chapterFile = defaultFile
  const defaultText = sources.get(defaultFile)
  if (!defaultText || !hasExperimentMapSection(defaultText)) {
    for (const [file, tex] of sources) {
      if (file.startsWith(plansDir) && hasExperimentMapSection(tex)) {
        chapterFile = file
        break
      }
    }
  }
  const sourceRel = path.relative(root, chapterFile).split(path.sep).join('/')
  const parsed = parseChapter(sources.get(chapterFile) ?? '', figureIndex(sources.values()), sourceRel)
  const data = chapterLanes(parsed)
  const chapter = { ...data, rev: createHash('sha256').update(JSON.stringify(data)).digest('hex') }
  if (cache.size >= 16) cache.delete(cache.keys().next().value!)
  cache.set(root, { stamp, chapter })
  return chapter
}

export async function loadChapter(repoRoot: string): Promise<ChapterSnapshot> {
  const root = await fs.realpath(repoRoot)
  for (let attempt = 0; ; attempt++) {
    try {
      return await readChapterOnce(root)
    } catch (error) {
      if (attempt >= 4 || !retryable(error)) throw error
      await sleep(25)
    }
  }
}

export function chapterIndex(chapter: ChapterSnapshot): ChapterIndex {
  return { experimentIds: new Set(chapter.experiments.map((e) => e.id)), chapterLaneIds: new Set([...chapter.lanes.map((l) => l.id), 'other']) }
}

export function watchChapter(repoRoot: string, onChange: () => void): () => void {
  const root = realpathSync(repoRoot)
  const watchers: FSWatcher[] = []
  const close = () => { for (const watcher of watchers.splice(0)) watcher.close() }
  try {
    for (const name of ['plans', 'prose']) {
      const dir = path.join(root, 'thesis', name)
      if (!existsSync(dir) || realpathSync(dir) !== dir || !lstatSync(dir).isDirectory()) continue
      const watcher = watch(dir, { persistent: false }, (_, file) => {
        if (!file || file.endsWith('.tex')) onChange()
      })
      watcher.on('error', (error: Error) => {
        console.warn(`chapter watch (${name}): ${error.message}`)
        const idx = watchers.indexOf(watcher)
        if (idx >= 0) watchers.splice(idx, 1)
        watcher.close()
      })
      watchers.push(watcher)
    }
  } catch (e) { close(); throw e }
  return close
}
