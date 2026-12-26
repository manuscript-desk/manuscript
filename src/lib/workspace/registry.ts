import { randomUUID } from 'node:crypto'
import { closeSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { z } from 'zod'

const registry = z.strictObject({
  format: z.literal(1),
  root: z.string().refine(p => path.isAbsolute(p) && !p.includes('\0')),
  how: z.enum(['main-checkout', 'code-checkout', 'author']),
  chosenAt: z.iso.datetime(),
})
type Choice = Pick<z.infer<typeof registry>, 'root' | 'how'>
export type RegistryRead = { kind: 'none' } | { kind: 'damaged' } | { kind: 'chosen'; root: string }

export function readRegistry(dir: string): RegistryRead {
  const file = path.join(dir, 'workspace.json')
  try {
    if (!lstatSync(file).isFile()) return { kind: 'damaged' }
    return { kind: 'chosen', root: registry.parse(JSON.parse(readFileSync(file, 'utf8'))).root }
  } catch (error) {
    return { kind: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'none' : 'damaged' }
  }
}

function write(dir: string, choice: Choice, replace: boolean): 'written' | 'exists' {
  const entry = registry.parse({ ...choice, format: 1, chosenAt: new Date().toISOString() })
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tmp = path.join(dir, `workspace-${randomUUID()}.tmp`)
  const dest = path.join(dir, 'workspace.json')
  const fd = openSync(tmp, 'wx', 0o600)
  try {
    try {
      writeFileSync(fd, JSON.stringify(entry, null, 2) + '\n')
      fsyncSync(fd)
    } finally { closeSync(fd) }
    if (replace) renameSync(tmp, dest)
    else {
      try { linkSync(tmp, dest) } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') return 'exists'
        throw error
      }
    }
    return 'written'
  } finally { if (lstatSync(tmp, { throwIfNoEntry: false })) unlinkSync(tmp) }
}

export const writeRegistryOnce = (dir: string, choice: Choice) => write(dir, choice, false)
export const replaceRegistry = (dir: string, choice: Choice): void => { write(dir, choice, true) }
