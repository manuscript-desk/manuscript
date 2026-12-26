import { spawn } from 'node:child_process'
import os from 'node:os'
import { texJail } from '../src/lib/latex/jail.ts'

const [root, command, ...args] = process.argv.slice(2)
if (!root || !command) {
  console.error('Usage: node manuscript/scripts/tex-jail.ts ROOT COMMAND [ARGS...]')
  process.exit(2)
}
let jail: Awaited<ReturnType<typeof texJail>>
try {
  jail = await texJail(root, command, args, process.env)
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
}
const child = spawn(jail.command, jail.args, { stdio: 'inherit', env: jail.env })
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => child.kill(signal))
let finished = false
const finish = async (code: number, message?: string) => {
  if (finished) return
  finished = true
  if (message) console.error(message)
  await jail.dispose()
  process.exit(code)
}
child.on('error', (error) => finish(1, `${command} could not start in the TeX jail: ${error.message}`))
child.on('close', (code, signal) => finish(code ?? 128 + (signal ? os.constants.signals[signal] : 0)))
