import { randomUUID } from 'node:crypto'
import { constants as flags, type Stats } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'

export const code = (error: unknown) => (error as NodeJS.ErrnoException)?.code
export const inspect = (file: string) => fs.lstat(file).catch((error: unknown) => {
  if (code(error) === 'ENOENT') return null
  throw error
})

export function insist(ok: unknown, detail: string): asserts ok {
  if (!ok) throw new Error(detail)
}

const readFlags = flags.O_RDONLY | flags.O_NOFOLLOW | flags.O_NONBLOCK
async function syncDir(dir: string) {
  const fd = await fs.open(dir, readFlags | flags.O_DIRECTORY)
  try { await fd.sync() } finally { await fd.close() }
}

export async function directory(dir: string, create = false): Promise<Stats | null> {
  let current = path.parse(dir).root
  for (const part of dir.slice(current.length).split(path.sep).filter(Boolean)) {
    const parent = current
    current = path.join(parent, part)
    let stat = await inspect(current)
    if (!stat && create) {
      await fs.mkdir(current, { mode: 0o700 }).catch((error: unknown) => { if (code(error) !== 'EEXIST') throw error })
      await syncDir(parent)
      stat = await fs.lstat(current)
    }
    if (!stat) return null
    insist(stat.isDirectory(), 'A storage path is not a plain directory.')
  }
  return fs.lstat(dir)
}

export const stamp = (s: Stats) => [s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs].join(':')
const plain = (s: Stats) => s.isFile() && s.nlink === 1

export async function readPlain(file: string) {
  if (!await directory(path.dirname(file))) return null
  const stat = await inspect(file)
  if (!stat) return null
  insist(plain(stat), 'A storage record is not a regular single-link file.')
  const fd = await fs.open(file, readFlags)
  try {
    const verify = (s: Stats) => insist(plain(s) && stamp(s) === stamp(stat), 'A storage record changed during cutover.')
    verify(await fd.stat())
    const bytes = await fd.readFile()
    verify(await fd.stat())
    verify(await fs.lstat(file))
    return { bytes, stat }
  } finally { await fd.close() }
}

export async function restoreTimes(file: string, expected: Stats, source: Stats) {
  insist(await directory(path.dirname(file)), 'The destination directory is missing.')
  const fd = await fs.open(file, readFlags)
  try {
    const stat = await fd.stat()
    insist(plain(stat) && stamp(stat) === stamp(expected), 'The copied record changed.')
    if ((stat.mode & 0o777) !== 0o600) await fd.chmod(0o600)
    await fd.utimes(source.atimeMs / 1000, source.mtimeMs / 1000)
    await fd.sync()
  } finally { await fd.close() }
}

export async function publish(file: string, bytes: Buffer, times?: Stats) {
  const dir = path.dirname(file)
  await directory(dir, true)
  const tmp = path.join(dir, `.cutover-${randomUUID()}.tmp`)
  const fd = await fs.open(tmp, 'wx', 0o600)
  try {
    try {
      await fd.writeFile(bytes)
      if (times) await fd.utimes(times.atimeMs / 1000, times.mtimeMs / 1000)
      await fd.sync()
    } finally { await fd.close() }
    await directory(dir)
    try { await fs.link(tmp, file) } catch (error) {
      if (code(error) !== 'EEXIST') throw error
      const existing = await readPlain(file)
      insist(existing && existing.bytes.equals(bytes), 'A partial copy differs from the legacy record.')
    }
  } finally { await fs.unlink(tmp) }
  await syncDir(dir)
}
