import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

export type BuildReason = 'no-build' | 'inputs-changed'
export type BuildOutcome = 'fresh' | 'built' | 'failed'

type BuildInput = { file: string } | { tree: string; skip: (relative: string) => boolean }

// The files `next build` reads. canvas/ and the thesis are read at run time, so they are not here.
// next-env.d.ts is left out because `next dev` and `next build` each rewrite it.
export const BUILD_INPUTS: readonly BuildInput[] = [
  { tree: 'src', skip: (relative) => /\.test\.tsx?$/.test(relative) || relative.startsWith('src/test/') || relative.includes('/tests/') || relative.includes('/fixtures/') || path.basename(relative) === '.DS_Store' },
  { file: 'package.json' },
  { file: 'package-lock.json' },
  // npm rewrites this whenever node_modules changes, so it stands for the installed packages.
  { file: 'node_modules/.package-lock.json' },
  { file: 'mac/Sources/ManuscriptSignerCore/contract.json' },
  { file: 'next.config.ts' },
  { file: 'tsconfig.json' },
  { file: 'tsconfig.build.json' },
  { file: '.env' },
  { file: '.env.local' },
  { file: '.env.production' },
  { file: '.env.production.local' },
]

const STAMP = '.next/manuscript-app-build.json'
const BUILD_ID = '.next/BUILD_ID'

function inputFiles(appDir: string): string[] {
  const files: string[] = []
  for (const input of BUILD_INPUTS) {
    if ('file' in input) { files.push(input.file); continue }
    for (const entry of fs.readdirSync(path.join(appDir, input.tree), { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue
      const relative = path.relative(appDir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/')
      if (!input.skip(relative)) files.push(relative)
    }
  }
  return files.sort()
}

const readOrNull = (file: string): Buffer | null => {
  try { return fs.readFileSync(file) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

export function fingerprint(appDir: string): string {
  const hash = createHash('sha256')
  for (const relative of inputFiles(appDir)) {
    const content = readOrNull(path.join(appDir, relative))
    hash.update(`${relative}\0${content === null ? '-' : content.length}\0`)
    if (content !== null) hash.update(content)
  }
  return hash.digest('hex')
}

function staleReason(appDir: string, current: string): BuildReason | null {
  const buildId = readOrNull(path.join(appDir, BUILD_ID))?.toString()
  let stamp: { fingerprint?: unknown; buildId?: unknown } | null = null
  try { stamp = JSON.parse(readOrNull(path.join(appDir, STAMP))?.toString() ?? 'null') } catch { stamp = null }
  if (buildId === undefined || stamp?.buildId !== buildId) return 'no-build'
  return stamp.fingerprint === current ? null : 'inputs-changed'
}

export function forgetBuild(appDir: string): void {
  fs.rmSync(path.join(appDir, STAMP), { force: true })
}

// The stamp is deleted before the build starts, so a build that stops half-way leaves no stamp and the next run builds again.
export async function ensureBuild(appDir: string, runBuild: (reason: BuildReason) => Promise<boolean>): Promise<BuildOutcome> {
  const current = fingerprint(appDir)
  const reason = staleReason(appDir, current)
  if (reason === null) return 'fresh'
  forgetBuild(appDir)
  if (!(await runBuild(reason))) return 'failed'
  const buildId = readOrNull(path.join(appDir, BUILD_ID))?.toString()
  if (buildId === undefined) return 'failed'
  const stamp = path.join(appDir, STAMP)
  const temporary = `${stamp}.${process.pid}.tmp`
  fs.writeFileSync(temporary, JSON.stringify({ fingerprint: current, buildId }))
  fs.renameSync(temporary, stamp)
  return 'built'
}

export function nextBuild(appDir: string, onOutput: (chunk: Buffer, stream: 'stdout' | 'stderr') => void): Promise<boolean> {
  const bin = createRequire(path.join(appDir, 'package.json')).resolve('next/dist/bin/next')
  const child = spawn(process.execPath, [bin, 'build'], { cwd: appDir, stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout.on('data', (chunk: Buffer) => onOutput(chunk, 'stdout'))
  child.stderr.on('data', (chunk: Buffer) => onOutput(chunk, 'stderr'))
  return new Promise((resolve) => {
    child.on('error', () => resolve(false))
    child.on('close', (code) => resolve(code === 0))
  })
}
