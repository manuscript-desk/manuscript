import fs from 'node:fs'
import net, { type AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BUNDLE_ID, main, type Steps } from './build.ts'

const onMac = process.platform === 'darwin'

let dest: string
let port: string

function bundle(at: string, id: string, marker: string) {
  fs.mkdirSync(path.join(at, 'Contents'), { recursive: true })
  fs.writeFileSync(path.join(at, 'Contents', 'Info.plist'), JSON.stringify({ CFBundleIdentifier: id }))
  fs.writeFileSync(path.join(at, 'Contents', 'marker'), marker)
}

const marker = (app = 'Manuscript.app') => fs.readFileSync(path.join(dest, app, 'Contents', 'marker'), 'utf8')
const entries = () => fs.existsSync(dest) ? fs.readdirSync(dest).sort() : []

function steps(overrides: Partial<Steps> = {}) {
  const calls: string[] = []
  const all: Steps = {
    servingLauncher: () => null,
    buildNext: async () => { calls.push('build'); return 'built' },
    fillBundle: (at) => { calls.push('fill'); bundle(at, BUNDLE_ID, 'new') },
    ...overrides,
  }
  return { steps: all, calls }
}

const install = (given: Steps) => main(['--dest', dest, '--port', port], given)

beforeEach(async () => {
  dest = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'manuscript-build-')), 'apps')
  const holder = net.createServer().listen(0, '127.0.0.1')
  await new Promise((resolve) => holder.once('listening', resolve))
  port = String((holder.address() as AddressInfo).port)
  await new Promise((resolve) => holder.close(resolve))
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(path.dirname(dest), { recursive: true, force: true })
})

describe('npm run mac', () => {
  it('refuses before it builds while a launcher serves this folder', async () => {
    const { steps: given, calls } = steps({ servingLauncher: () => 4242 })
    expect(await install(given)).toBe(1)
    expect(calls).toEqual([])
    expect(fs.existsSync(dest)).toBe(false)
  })

  it('installs nothing after a failed build', async () => {
    const { steps: given, calls } = steps({ buildNext: async () => 'failed' })
    expect(await install(given)).toBe(1)
    expect(calls).toEqual([])
    expect(fs.existsSync(dest)).toBe(false)
  })

  it('refuses a bad port with the usage line', async () => {
    expect(await main(['--dest', dest, '--port', '70000'], steps().steps)).toBe(2)
  })

  it('installs into an empty folder and leaves nothing beside the app', async () => {
    const { steps: given, calls } = steps()
    expect(await install(given)).toBe(0)
    expect(calls).toEqual(['build', 'fill'])
    expect(marker()).toBe('new')
    expect(entries()).toEqual(['Manuscript.app'])
  })

  it.runIf(onMac)('replaces the Manuscript.app that it installed before', async () => {
    bundle(path.join(dest, 'Manuscript.app'), BUNDLE_ID, 'old')
    expect(await install(steps().steps)).toBe(0)
    expect(marker()).toBe('new')
    expect(entries()).toEqual(['Manuscript.app'])
  })

  it.each([
    ['another bundle identifier', (at: string) => bundle(at, 'com.example.manuscript', 'foreign')],
    ['no Info.plist', (at: string) => fs.mkdirSync(path.join(at, 'Contents'), { recursive: true })],
  ])('refuses to replace a Manuscript.app with %s before building, and leaves it as it was', async (_, make) => {
    make(path.join(dest, 'Manuscript.app'))
    const before = fs.readdirSync(path.join(dest, 'Manuscript.app', 'Contents')).sort()
    const { steps: given, calls } = steps()
    expect(await install(given)).toBe(1)
    expect(calls).toEqual([])
    expect(fs.readdirSync(path.join(dest, 'Manuscript.app', 'Contents')).sort()).toEqual(before)
    expect(entries()).toEqual(['Manuscript.app'])
  })

  it.each([
    ['a link to nowhere', path.join(os.tmpdir(), 'manuscript-build-no-such-app')],
    ['a link to an app it installed', null],
  ])('refuses to replace a Manuscript.app that is %s before building, and leaves the link as it was', async (_, target) => {
    const real = target ?? path.join(path.dirname(dest), 'Real.app')
    if (target === null) bundle(real, BUNDLE_ID, 'old')
    fs.mkdirSync(dest, { recursive: true })
    fs.symlinkSync(real, path.join(dest, 'Manuscript.app'))
    const { steps: given, calls } = steps()
    expect(await install(given)).toBe(1)
    expect(calls).toEqual([])
    expect(fs.readlinkSync(path.join(dest, 'Manuscript.app'))).toBe(real)
    expect(entries()).toEqual(['Manuscript.app'])
  })

  it.runIf(onMac)('puts the old app back when the new one cannot be renamed into place', async () => {
    bundle(path.join(dest, 'Manuscript.app'), BUNDLE_ID, 'old')
    const rename = fs.renameSync
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (String(from).endsWith(`.Manuscript-${process.pid}.app`)) throw Object.assign(new Error('rename failed'), { code: 'EIO' })
      rename(from, to)
    })
    await expect(install(steps().steps)).rejects.toThrow('rename failed')
    expect(marker()).toBe('old')
    expect(entries()).toEqual(['Manuscript.app'])
  })

  it.runIf(onMac)('keeps the previous copy and names its path when both the swap and restore renames fail', async () => {
    bundle(path.join(dest, 'Manuscript.app'), BUNDLE_ID, 'old')
    const previousName = `.Manuscript-${process.pid}-previous.app`
    const previousPath = path.join(dest, previousName)
    const rename = fs.renameSync
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (String(from).endsWith(`.Manuscript-${process.pid}.app`)) throw Object.assign(new Error('swap failed'), { code: 'EIO' })
      if (String(from).endsWith(previousName)) throw Object.assign(new Error('restore failed'), { code: 'EIO' })
      rename(from, to)
    })
    await expect(install(steps().steps)).rejects.toThrow(previousPath)
    expect(marker(previousName)).toBe('old')
    expect(entries()).toEqual([previousName])
  })

  it('warns when a ::1-only server holds the port', async () => {
    const holder = net.createServer((socket) => socket.end()).listen(0, '::1')
    await new Promise((resolve) => holder.once('listening', resolve))
    const heldPort = String((holder.address() as AddressInfo).port)
    try {
      expect(await main(['--dest', dest, '--port', heldPort], steps().steps)).toBe(0)
      expect(console.log).toHaveBeenCalledWith(expect.stringContaining(`Something else already serves port ${heldPort}`))
    } finally {
      await new Promise((resolve) => holder.close(resolve))
    }
  })

  it('sweeps what a run that has ended left behind, and keeps what a live run is making', async () => {
    const ended = 999_999
    const live = process.ppid
    for (const name of [`.Manuscript-${ended}.app`, `.Manuscript-${ended}.scratch`, `.Manuscript-${ended}-previous.app`, `.Manuscript-${live}.app`, `.Manuscript-${live}.scratch`]) {
      fs.mkdirSync(path.join(dest, name), { recursive: true })
    }
    expect(await install(steps().steps)).toBe(0)
    expect(entries()).toEqual([`.Manuscript-${live}.app`, `.Manuscript-${live}.scratch`, 'Manuscript.app'])
  })

  it('removes its staging folders when filling the bundle fails', async () => {
    const { steps: given } = steps({ fillBundle: () => { throw new Error('swift build failed') } })
    await expect(install(given)).rejects.toThrow('swift build failed')
    expect(entries()).toEqual([])
  })
})

it.runIf(onMac)('ships only the signed helper and keeps its code hash when the app port changes', async () => {
  const { execFileSync, spawnSync } = await import('node:child_process')
  const { realSteps } = await import('./build.ts')
  const hashes = []
  let first: Buffer | undefined
  const signatures: string[] = []
  for (const port of ['3555', '3556']) {
    const directory = path.join(dest, port)
    expect(await main(['--dest', directory, '--port', port], { ...realSteps, servingLauncher: () => null, buildNext: async () => 'fresh' })).toBe(0)
    const app = path.join(directory, 'Manuscript.app')
    const helper = path.join(app, 'Contents/Helpers/ManuscriptSigner')
    expect(fs.readFileSync(path.join(app, 'Contents/Resources/AppIcon.icns')).equals(fs.readFileSync(path.resolve(import.meta.dirname, '..', 'assets', 'AppIcon.icns')))).toBe(true)
    expect(fs.readdirSync(path.dirname(helper))).toEqual(['ManuscriptSigner'])
    expect(fs.readdirSync(app, { recursive: true }).map(String).filter((file) => /TestHost|contract\.json|SignerCore\.bundle/.test(file))).toEqual([])
    expect(fs.statSync(helper).mode & 0o777).toBe(0o755)
    execFileSync('/usr/bin/codesign', ['--verify', '--strict', helper])
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app])
    const detail = spawnSync('/usr/bin/codesign', ['-dv', '--verbose=4', helper], { encoding: 'utf8' }).stderr
    expect(detail).toContain('Identifier=org.manuscript.app.signer')
    const flags = /flags=0x([0-9a-f]+)\(([^)]*)\)/.exec(detail)
    expect(Number.parseInt(flags?.[1] ?? '', 16) & 0x10000).toBe(0x10000)
    expect(flags?.[2].split(',')).toContain('runtime')
    expect(detail).toContain('Signature=adhoc')
    signatures.push(flags![0])
    const hash = /^CDHash=([0-9a-f]{40})$/m.exec(detail)?.[1]
    expect(hash).toBeTruthy()
    hashes.push(hash)
    expect(spawnSync(helper, ['--test-chrome', '/bin/false'], { env: { ...process.env, MANUSCRIPT_RESEARCH_CHROME: '/bin/false' } }).status).toBe(64)
    const untouched = fs.mkdtempSync(path.join(directory, 'profile-'))
    const input = path.join(directory, 'unknown-request')
    fs.writeFileSync(input, 'unrecognised request')
    const fd5 = fs.openSync(input, 'r'), fd6 = fs.openSync(path.join(directory, 'reply'), 'wx')
    try {
      const refused = spawnSync(helper, ['--exec-gate'], { cwd: untouched, timeout: 2000,
        stdio: ['ignore', 'ignore', 'ignore', 'ignore', 'ignore', fd5, fd6] })
      expect(refused.status).toBe(64)
      expect(fs.fstatSync(fd6).size).toBe(0)
    } finally { fs.closeSync(fd5); fs.closeSync(fd6) }
    expect(fs.readdirSync(untouched)).toEqual([])
    const image = fs.readFileSync(helper)
    if (first) expect(first.equals(image)).toBe(true)
    first = image
    for (const forbidden of ['--exec-gate', '--test-chrome', '--fixture', '--spki', directory, 'MANUSCRIPT_RESEARCH_CHROME', path.resolve(import.meta.dirname, '../..')]) {
      expect(image.includes(Buffer.from(forbidden)), forbidden).toBe(false)
    }
  }
  expect(hashes[1]).toBe(hashes[0])
  process.stdout.write('Helper signatures: ' + signatures.join(', ') + '\n')
  process.stdout.write('Helper CDHash (3555, 3556): ' + hashes.join(', ') + '\n')
}, 180_000)
