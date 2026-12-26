import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { servingLauncher } from './launchers.ts'

let appDir: string
let other: string
let decoy: ChildProcess | null = null

// A process with the launcher's command line that only waits.
function startDecoy(dir: string, port = 35999) {
  decoy = spawn(process.execPath, ['--eval', 'setInterval(() => {}, 1000)', path.join(dir, 'mac/serve.ts'), '--app-dir', dir, '--port', String(port)], { stdio: 'ignore' })
  return decoy
}

beforeEach(() => {
  appDir = fs.mkdtempSync(path.join(os.tmpdir(), 'manuscript-launchers-'))
  other = fs.mkdtempSync(path.join(os.tmpdir(), 'manuscript-launchers-other-'))
})

afterEach(() => {
  decoy?.kill('SIGKILL')
  decoy = null
  fs.rmSync(appDir, { recursive: true, force: true })
  fs.rmSync(other, { recursive: true, force: true })
})

async function eventually<T>(read: () => T, wanted: T, ms = 2000): Promise<T> {
  const deadline = Date.now() + ms
  let value = read()
  while (value !== wanted && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20))
    value = read()
  }
  return value
}

it('finds the launcher that serves this folder, by its identity on disk', async () => {
  const launcher = startDecoy(appDir)
  expect(await eventually(() => servingLauncher(appDir), launcher.pid)).toBe(launcher.pid)
  expect(servingLauncher(fs.realpathSync(appDir))).toBe(launcher.pid)
  expect(servingLauncher(other)).toBeNull()
})

it('finds none once the launcher has gone', async () => {
  const launcher = startDecoy(appDir)
  await eventually(() => servingLauncher(appDir), launcher.pid)
  launcher.kill('SIGKILL')
  expect(await eventually(() => servingLauncher(appDir), null)).toBeNull()
})

it('ignores a launcher that serves another folder', async () => {
  const launcher = startDecoy(other)
  await eventually(() => servingLauncher(other), launcher.pid)
  expect(servingLauncher(appDir)).toBeNull()
})
