import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import path from 'node:path'

const stat = (file: string) => lstatSync(file, { throwIfNoEntry: false })
const text = (file: string) => readFileSync(file, 'utf8').trim()

function gitDir(root: string): string | null {
  const dot = path.join(root, '.git')
  if (stat(dot)?.isDirectory()) return dot
  if (!stat(dot)?.isFile()) return null
  const pointer = /^gitdir: (.+)$/.exec(text(dot))
  return pointer ? path.resolve(root, pointer[1]) : null
}

function commonGitDir(root: string): string | null {
  try {
    const git = gitDir(root)
    return git ? realpathSync.native(/* turbopackIgnore: true */ path.resolve(git, text(path.join(git, 'commondir')))) : null
  } catch { return null }
}

export function mainCheckout(root: string): { linked: boolean; main: string | null } {
  const dot = stat(path.join(root, '.git'))
  if (!dot || dot.isDirectory()) return { linked: false, main: null }
  const common = commonGitDir(root)
  return { linked: true, main: common && path.basename(common) === '.git' ? path.dirname(common) : null }
}

export function branchOf(root: string): string | null {
  try {
    const git = gitDir(root)
    if (!git) return null
    const head = text(path.join(git, 'HEAD'))
    return /^ref: refs\/heads\/(.+)$/.exec(head)?.[1] ?? (/^[a-f0-9]{40,64}$/.test(head) ? head.slice(0, 12) : null)
  } catch { return null }
}

export function divergentCanvas(root: string, main: string): boolean {
  const dir = path.join(root, 'manuscript/canvas')
  const other = path.join(main, 'manuscript/canvas')
  try {
    if (!stat(dir)) return false
    if (!stat(dir)?.isDirectory() || realpathSync.native(dir) !== dir) return true
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'cards' && entry.isDirectory()) {
        for (const c of readdirSync(path.join(dir, 'cards'), { withFileTypes: true })) {
          if (c.name === '.gitkeep' && c.isFile()) continue
          const file = path.join('cards', c.name)
          if (!c.isFile() || !stat(path.join(other, file))?.isFile() ||
              !readFileSync(path.join(dir, file)).equals(readFileSync(path.join(other, file)))) return true
        }
      } else if (entry.name === 'board.json' && entry.isFile()) {
        const board = text(path.join(dir, entry.name))
        const empty = { version: 1, lanes: [], hidden: [], layout: {}, stickies: [], edges: [] }
        if (JSON.stringify(JSON.parse(board)) !== JSON.stringify(empty) && board !== text(path.join(other, entry.name))) return true
      } else return true
    }
    return false
  } catch { return true }
}
