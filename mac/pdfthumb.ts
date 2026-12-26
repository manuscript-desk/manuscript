import { execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const HELPER_SOURCES = [
  'mac/Sources/pdfthumb/main.swift',
  'mac/Package.swift',
] as const

export function pdfThumbSourceHash(appDir: string): string {
  const hash = createHash('sha256')
  for (const relative of HELPER_SOURCES) {
    const content = fs.readFileSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ appDir, relative))
    hash.update(`${relative}\0${content.length}\0`)
    hash.update(content)
  }
  return hash.digest('hex')
}

export function pdfThumbDir(appDir: string, hash = pdfThumbSourceHash(appDir)): string {
  return path.join(appDir, '.cache', 'pdfthumb', hash)
}

export function pdfThumbPath(appDir: string, hash = pdfThumbSourceHash(appDir)): string {
  return path.join(pdfThumbDir(appDir, hash), 'pdfthumb')
}

function ensurePrivateDir(folder: string): void {
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
  fs.chmodSync(folder, 0o700)
  const stat = fs.lstatSync(folder)
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error(`${folder} is not a real directory.`)
  }
}

export function buildPdfThumb(appDir: string): string {
  const macDir = path.join(appDir, 'mac')
  execFileSync('swift', ['build', '-c', 'release', '--package-path', macDir, '--product', 'pdfthumb'], {
    stdio: ['ignore', 2, 'inherit'],
  })
  const binDir = execFileSync('swift', ['build', '-c', 'release', '--package-path', macDir, '--show-bin-path'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  }).trim()
  const built = path.join(binDir, 'pdfthumb')
  const hash = pdfThumbSourceHash(appDir)
  const parent = path.join(appDir, '.cache', 'pdfthumb')
  const folder = path.join(parent, hash)
  ensurePrivateDir(path.join(appDir, '.cache'))
  ensurePrivateDir(parent)
  ensurePrivateDir(folder)

  const target = path.join(folder, 'pdfthumb')
  const temp = path.join(folder, `.pdfthumb.${randomBytes(8).toString('hex')}.tmp`)
  try {
    fs.copyFileSync(built, temp)
    fs.chmodSync(temp, 0o500)
    fs.renameSync(temp, target)
  } catch (error) {
    fs.rmSync(temp, { force: true })
    throw error
  }
  for (const entry of fs.readdirSync(folder)) {
    if (entry !== 'pdfthumb') fs.rmSync(path.join(folder, entry), { recursive: true, force: true })
  }
  return fs.realpathSync(target)
}

if (import.meta.main) {
  const appDir = path.dirname(import.meta.dirname)
  console.log(buildPdfThumb(appDir))
}
