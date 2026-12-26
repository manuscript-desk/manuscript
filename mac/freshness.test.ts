import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BUILD_INPUTS, ensureBuild, nextBuild, type BuildReason } from './freshness.ts'

// What `next build` reads, one file for each kind of input.
const BUILD_FILES = [
  'src/app/page.tsx',
  'src/experiment-map/chapter/parse.ts',
  'package.json',
  'package-lock.json',
  'node_modules/.package-lock.json',
  'mac/Sources/ManuscriptSignerCore/contract.json',
  'next.config.ts',
  'tsconfig.json',
  'tsconfig.build.json',
  '.env',
  '.env.local',
  '.env.production',
  '.env.production.local',
]

let appDir: string

const write = (relative: string, content: string) => {
  fs.mkdirSync(path.dirname(path.join(appDir, relative)), { recursive: true })
  fs.writeFileSync(path.join(appDir, relative), content)
}
const exists = (relative: string) => fs.existsSync(path.join(appDir, relative))

function fakeBuild(outcome: 'ok' | 'fail' | 'crash' = 'ok', during?: () => void) {
  const reasons: BuildReason[] = []
  const run = async (reason: BuildReason) => {
    reasons.push(reason)
    during?.()
    if (outcome === 'crash') throw new Error('the build stopped half-way')
    if (outcome === 'fail') return false
    write('.next/BUILD_ID', `build-${Math.random()}`)
    return true
  }
  return { run, reasons }
}

beforeEach(() => {
  appDir = fs.mkdtempSync(path.join(os.tmpdir(), 'manuscript-freshness-'))
  for (const file of BUILD_FILES) write(file, JSON.stringify({ was: file }))
  write('src/lib/thing.test.ts', 'test')
  write('canvas/board.json', '{}')
})

afterEach(() => fs.rmSync(appDir, { recursive: true, force: true }))

describe('ensureBuild', () => {
  it('builds when there is no build, then finds it fresh', async () => {
    const first = fakeBuild()
    expect(await ensureBuild(appDir, first.run)).toBe('built')
    expect(first.reasons).toEqual(['no-build'])
    const second = fakeBuild()
    expect(await ensureBuild(appDir, second.run)).toBe('fresh')
    expect(second.reasons).toEqual([])
  })

  it('has a file in this test for every build input', () => {
    for (const input of BUILD_INPUTS) {
      expect(BUILD_FILES.some((file) => 'file' in input ? file === input.file : file.startsWith(`${input.tree}/`)), JSON.stringify(input)).toBe(true)
    }
  })

  it.each(BUILD_FILES)('builds again after a change to %s', async (file) => {
    await ensureBuild(appDir, fakeBuild().run)
    write(file, 'changed')
    const again = fakeBuild()
    expect(await ensureBuild(appDir, again.run)).toBe('built')
    expect(again.reasons).toEqual(['inputs-changed'])
  })

  it('builds again after an env file appears and after it goes', async () => {
    fs.rmSync(path.join(appDir, '.env.local'))
    await ensureBuild(appDir, fakeBuild().run)
    write('.env.local', 'A=1')
    expect(await ensureBuild(appDir, fakeBuild().run)).toBe('built')
    fs.rmSync(path.join(appDir, '.env.local'))
    expect(await ensureBuild(appDir, fakeBuild().run)).toBe('built')
  })

  it.each([
    ['a test', 'src/lib/thing.test.ts'],
    ['the canvas', 'canvas/board.json'],
    ['a test helper', 'src/test/dom.ts'],
    ['a tests/ helper', 'src/experiment-map/tests/helpers.ts'],
    ['a test fixture', 'src/experiment-map/chapter/fixtures/chapter-1.tex'],
  ])('stays fresh after a change to %s', async (_, file) => {
    await ensureBuild(appDir, fakeBuild().run)
    write(file, 'changed')
    expect(await ensureBuild(appDir, fakeBuild().run)).toBe('fresh')
  })

  it('pins tsconfig.build.json exclude, next.config.ts tsconfigPath and force-dynamic', () => {
    const manuscriptDir = path.dirname(import.meta.dirname)
    const nextConfig = fs.readFileSync(path.join(manuscriptDir, 'next.config.ts'), 'utf8')
    expect(nextConfig).toContain('tsconfigPath: "tsconfig.build.json"')
    const layout = fs.readFileSync(path.join(manuscriptDir, 'src/app/layout.tsx'), 'utf8')
    expect(layout).toContain('export const dynamic = "force-dynamic"')

    const buildConfig = JSON.parse(fs.readFileSync(path.join(manuscriptDir, 'tsconfig.build.json'), 'utf8')) as { exclude: string[] }
    const checkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'manuscript-tsconfig-build-'))
    const tscBin = path.join(manuscriptDir, 'node_modules', '.bin', 'tsc')
    try {
      const writeCheck = (relative: string, content: string) => {
        fs.mkdirSync(path.dirname(path.join(checkDir, relative)), { recursive: true })
        fs.writeFileSync(path.join(checkDir, relative), content)
      }
      writeCheck('tsconfig.build.json', JSON.stringify({ compilerOptions: { noEmit: true, strict: true }, exclude: buildConfig.exclude }))
      writeCheck('src/app/page.ts', 'export const ok: number = 1\n')
      writeCheck('src/lib/broken.test.ts', 'export const bad: number = "not a number"\n')
      writeCheck('src/test/broken.ts', 'export const bad: number = "not a number"\n')
      writeCheck('src/experiment-map/tests/broken.ts', 'export const bad: number = "not a number"\n')

      const withTestErrors = spawnSync(tscBin, ['--noEmit', '-p', path.join(checkDir, 'tsconfig.build.json')], { encoding: 'utf8' })
      expect(withTestErrors.status, withTestErrors.stdout + withTestErrors.stderr).toBe(0)

      writeCheck('src/lib/broken.ts', 'export const bad: number = "not a number"\n')
      const withSrcError = spawnSync(tscBin, ['--noEmit', '-p', path.join(checkDir, 'tsconfig.build.json')], { encoding: 'utf8' })
      expect(withSrcError.status).not.toBe(0)
      expect(withSrcError.stdout + withSrcError.stderr).toContain('src/lib/broken.ts')
    } finally {
      fs.rmSync(checkDir, { recursive: true, force: true })
    }
  }, 30_000)

  it('builds again after a failed build', async () => {
    expect(await ensureBuild(appDir, fakeBuild('fail').run)).toBe('failed')
    const again = fakeBuild()
    expect(await ensureBuild(appDir, again.run)).toBe('built')
    expect(again.reasons).toEqual(['no-build'])
  })

  it('builds again after a build that stopped half-way over a good one', async () => {
    await ensureBuild(appDir, fakeBuild().run)
    write('src/app/page.tsx', 'changed')
    await expect(ensureBuild(appDir, fakeBuild('crash').run)).rejects.toThrow()
    write('src/app/page.tsx', JSON.stringify({ was: 'src/app/page.tsx' }))
    const again = fakeBuild()
    expect(await ensureBuild(appDir, again.run)).toBe('built')
    expect(again.reasons).toEqual(['no-build'])
  })

  it('builds again when another build replaced the one it stamped', async () => {
    await ensureBuild(appDir, fakeBuild().run)
    write('.next/BUILD_ID', 'from npm run build')
    const again = fakeBuild()
    expect(await ensureBuild(appDir, again.run)).toBe('built')
    expect(again.reasons).toEqual(['no-build'])
  })

  it('builds again when the stamp cannot be read', async () => {
    await ensureBuild(appDir, fakeBuild().run)
    write('.next/manuscript-app-build.json', '{"fingerprint": ')
    const again = fakeBuild()
    expect(await ensureBuild(appDir, again.run)).toBe('built')
    expect(again.reasons).toEqual(['no-build'])
  })

  it('builds again when a file changed while the build ran', async () => {
    await ensureBuild(appDir, fakeBuild('ok', () => write('src/app/page.tsx', 'edited during the build')).run)
    expect(await ensureBuild(appDir, fakeBuild().run)).toBe('built')
  })
})

describe('nextBuild', () => {
  const STAMP = '.next/manuscript-app-build.json'

  function stubNext(exitCode: number) {
    write('node_modules/next/package.json', '{"name":"next"}')
    write('node_modules/next/dist/bin/next', `
console.log('compiling ' + process.argv.slice(2).join(' '))
if (${exitCode} !== 0) { console.error('Type error: boom'); process.exit(${exitCode}) }
require('node:fs').writeFileSync('.next/BUILD_ID', 'new')
`)
  }

  const realBuild = (output: string[]) => () => nextBuild(appDir, (chunk) => output.push(chunk.toString()))

  it('stamps a build that next finishes', async () => {
    write('.next/BUILD_ID', 'old')
    stubNext(0)
    const output: string[] = []
    expect(await ensureBuild(appDir, realBuild(output))).toBe('built')
    expect(output.join('')).toContain('compiling build')
    expect(JSON.parse(fs.readFileSync(path.join(appDir, STAMP), 'utf8'))).toMatchObject({ buildId: 'new' })
  })

  it('fails a build that next exits 1 from, though an older build is on disk, and stamps nothing', async () => {
    await ensureBuild(appDir, fakeBuild().run)
    write('src/app/page.tsx', 'changed')
    stubNext(1)
    const output: string[] = []
    expect(await ensureBuild(appDir, realBuild(output))).toBe('failed')
    expect(output.join('')).toContain('Type error: boom')
    expect(exists('.next/BUILD_ID')).toBe(true)
    expect(exists(STAMP)).toBe(false)
  })
})
