import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { ensureBuild, nextBuild, type BuildOutcome } from './freshness.ts'
import { servingLauncher } from './launchers.ts'
import { buildPdfThumb } from './pdfthumb.ts'
import { portInUse } from './port.ts'

const USAGE = 'usage: npm run mac -- [--port N] [--dest DIR]'
export const BUNDLE_ID = 'org.manuscript.app'

const macDir = import.meta.dirname
const appDir = path.dirname(macDir)

/** The steps of `npm run mac` that reach outside the destination folder. */
export type Steps = {
  servingLauncher: () => number | null
  buildNext: () => Promise<BuildOutcome>
  /** Fills an empty bundle folder; `scratch` is a folder beside it for files that do not ship. */
  fillBundle: (bundle: string, scratch: string, port: number) => void
}

class Refusal extends Error {}

function options(argv: string[]): { port: number; dest: string } | null {
  try {
    const { values } = parseArgs({ args: argv, options: { port: { type: 'string', default: '3000' }, dest: { type: 'string', default: path.join(os.homedir(), 'Applications') } } })
    const port = Number(values.port)
    return Number.isInteger(port) && port > 0 && port < 65536 ? { port, dest: path.resolve(values.dest) } : null
  } catch {
    return null
  }
}

const run = (command: string, args: string[]) => execFileSync(command, args, { stdio: ['ignore', 'inherit', 'inherit'] })

// npm puts node_modules/.bin folders in front of PATH for its scripts; the server should see the shell's own PATH.
const shellPath = (process.env.PATH ?? '').split(':').filter((entry) => entry && !entry.endsWith('/node_modules/.bin') && !entry.endsWith('/node-gyp-bin')).join(':')

const executable = (file: string) => {
  try {
    fs.accessSync(file, fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

const nodeOnPath = () => shellPath.split(':').map((folder) => path.join(folder, 'node')).find(executable) ?? process.execPath

function makeIcon(resources: string, scratch: string): void {
  const prebuilt = path.join(appDir, 'assets', 'AppIcon.icns')
  if (fs.existsSync(prebuilt)) {
    fs.copyFileSync(prebuilt, path.join(resources, 'AppIcon.icns'))
    return
  }
  const svg = path.join(appDir, 'assets', 'icon.svg')
  run('qlmanage', ['-t', '-s', '824', '-o', scratch, svg])
  const iconset = path.join(scratch, 'AppIcon.iconset')
  run('swift', [path.join(macDir, 'make-icon.swift'), svg, path.join(scratch, 'icon.svg.png'), iconset])
  run('iconutil', ['-c', 'icns', iconset, '-o', path.join(resources, 'AppIcon.icns')])
}

function writeInfo(contents: string, config: { appDir: string; node: string; path: string; port: number }): void {
  const { version } = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8')) as { version: string }
  const plist = path.join(contents, 'Info.plist')
  fs.writeFileSync(plist, JSON.stringify({
    CFBundleIdentifier: BUNDLE_ID,
    CFBundleName: 'Manuscript',
    CFBundleDisplayName: 'Manuscript',
    CFBundleExecutable: 'Manuscript',
    CFBundlePackageType: 'APPL',
    CFBundleShortVersionString: version,
    CFBundleVersion: version,
    CFBundleIconFile: 'AppIcon',
    LSMinimumSystemVersion: '14.0',
    LSApplicationCategoryType: 'public.app-category.productivity',
    NSHighResolutionCapable: true,
    NSPrincipalClass: 'NSApplication',
    NSAppTransportSecurity: { NSAllowsLocalNetworking: true },
    ManuscriptConfig: config,
  }))
  run('plutil', ['-convert', 'xml1', plist])
}

function bundleId(app: string): string | null {
  try {
    return execFileSync('plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', path.join(app, 'Contents', 'Info.plist')], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return null
  }
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

const LEFTOVER = /^\.Manuscript-(\d+)(?:-previous)?\.(?:app|scratch)$/

function checkInstallTarget(installed: string): boolean {
  const existing = fs.lstatSync(installed, { throwIfNoEntry: false })
  if (existing?.isSymbolicLink()) throw new Refusal(`${installed} is a symbolic link, so npm run mac leaves it alone. Remove it, or pass --dest with another folder.`)
  if (existing === undefined) return false
  const found = bundleId(installed)
  if (found !== BUNDLE_ID) throw new Refusal(`${installed} is another app (${found ?? 'it has no bundle identifier'}), so npm run mac leaves it alone. Move it, or pass --dest with another folder.`)
  return true
}

/** Stages a bundle beside `<dest>/Manuscript.app` and renames it into place, so the old app works until the new one is whole. */
function install(dest: string, fill: (bundle: string, scratch: string) => void): string {
  fs.mkdirSync(dest, { recursive: true })
  for (const entry of fs.readdirSync(dest)) {
    const pid = Number(LEFTOVER.exec(entry)?.[1])
    if (pid === process.pid || (pid > 0 && !alive(pid))) fs.rmSync(path.join(dest, entry), { recursive: true, force: true })
  }
  const installed = path.join(dest, 'Manuscript.app')
  const staged = path.join(dest, `.Manuscript-${process.pid}.app`)
  const scratch = path.join(dest, `.Manuscript-${process.pid}.scratch`)
  const previous = path.join(dest, `.Manuscript-${process.pid}-previous.app`)
  try {
    fs.mkdirSync(staged)
    fs.mkdirSync(scratch)
    fill(staged, scratch)
    const replacing = checkInstallTarget(installed)
    if (replacing) fs.renameSync(installed, previous)
    try {
      fs.renameSync(staged, installed)
    } catch (error) {
      if (replacing) {
        try {
          fs.renameSync(previous, installed)
        } catch (restoreError) {
          throw new Error(`Could not move the new app into ${installed} (${(error as Error).message}), and could not put the old app back (${(restoreError as Error).message}). Your previous copy is still at ${previous}.`, { cause: error })
        }
      }
      throw error
    }
    if (replacing) fs.rmSync(previous, { recursive: true, force: true })
  } finally {
    for (const leftover of [staged, scratch]) fs.rmSync(leftover, { recursive: true, force: true })
  }
  return installed
}

export async function main(argv: string[], steps: Steps): Promise<number> {
  const parsed = options(argv)
  if (parsed === null) {
    console.error(USAGE)
    return 2
  }
  const { port, dest } = parsed
  const launcher = steps.servingLauncher()
  if (launcher !== null) {
    console.error(`Manuscript is running from this folder (its server is process ${launcher}), and a build now would replace the files it serves. Quit Manuscript first, then run npm run mac again.`)
    return 1
  }
  try {
    checkInstallTarget(path.join(dest, 'Manuscript.app'))
  } catch (error) {
    if (!(error instanceof Refusal)) throw error
    console.error(error.message)
    return 1
  }
  if (await steps.buildNext() === 'failed') {
    console.error('next build failed, so Manuscript.app was not installed.')
    return 1
  }
  let installed: string
  try {
    installed = install(dest, (bundle, scratch) => steps.fillBundle(bundle, scratch, port))
  } catch (error) {
    if (!(error instanceof Refusal)) throw error
    console.error(error.message)
    return 1
  }
  console.log(`Installed ${installed}. It serves http://127.0.0.1:${port}.`)
  if (await portInUse(port)) console.log(`Something else already serves port ${port}, such as npm run dev or a Manuscript built from another folder, so Manuscript will say that the port is in use until it stops.`)
  return 0
}

export const realSteps: Steps = {
  servingLauncher: () => servingLauncher(appDir),
  buildNext: () => ensureBuild(appDir, (reason) => {
    console.log(reason === 'no-build' ? 'Building the app.' : 'The code changed, so building the app again.')
    return nextBuild(appDir, (chunk, stream) => process[stream].write(chunk))
  }),
  fillBundle: (bundle, scratch, port) => {
    buildPdfThumb(appDir)
    run('swift', ['build', '-c', 'release', '--package-path', macDir, '--product', 'Manuscript'])
    const binary = path.join(execFileSync('swift', ['build', '-c', 'release', '--package-path', macDir, '--show-bin-path'], { encoding: 'utf8' }).trim(), 'Manuscript')
    const contents = path.join(bundle, 'Contents')
    fs.mkdirSync(path.join(contents, 'MacOS'), { recursive: true })
    fs.mkdirSync(path.join(contents, 'Resources'), { recursive: true })
    fs.copyFileSync(binary, path.join(contents, 'MacOS', 'Manuscript'))
    const helpers = path.join(contents, 'Helpers')
    fs.mkdirSync(helpers)
    const signer = path.join(helpers, 'ManuscriptSigner')
    const signerBuild = ['build', '-c', 'release', '--package-path', macDir, '--scratch-path', path.join(scratch, 'signer'), '-Xlinker', '-S']
    run('swift', [...signerBuild, '--product', 'ManuscriptSigner'])
    const products = execFileSync('swift', [...signerBuild, '--show-bin-path'], { encoding: 'utf8' }).trim()
    fs.copyFileSync(path.join(products, 'ManuscriptSigner'), signer)
    fs.chmodSync(signer, 0o755)
    run('/usr/bin/codesign', ['--force', '--sign', '-', '--options', 'runtime', '--identifier', BUNDLE_ID + '.signer', signer])
    run('/usr/bin/codesign', ['--verify', '--strict', signer])
    makeIcon(path.join(contents, 'Resources'), scratch)
    writeInfo(contents, { appDir, node: nodeOnPath(), path: shellPath, port })
    run('/usr/bin/codesign', ['--force', '--sign', '-', bundle])
    run('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle])
  },
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2), realSteps)
