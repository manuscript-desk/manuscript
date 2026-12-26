import { execFileSync } from 'node:child_process'
import fs from 'node:fs'

const sameFolder = (a: string, b: string) => {
  try {
    const [first, second] = [fs.statSync(a), fs.statSync(b)]
    return first.dev === second.dev && first.ino === second.ino
  } catch { return false }
}

/** The pid of a running `mac/serve.ts --app-dir <appDir>`, as the app starts it, or null. */
export function servingLauncher(appDir: string): number | null {
  const listing = execFileSync('ps', ['-axww', '-o', 'pid=,args='], { encoding: 'utf8' })
  for (const line of listing.split('\n')) {
    const match = /^\s*(\d+) .*\/mac\/serve\.ts --app-dir (.+) --port \d+$/.exec(line)
    if (match && Number(match[1]) !== process.pid && sameFolder(match[2], appDir)) return Number(match[1])
  }
  return null
}
