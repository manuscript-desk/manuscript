import { spawn, spawnSync } from 'node:child_process'
import http from 'node:http'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'

import { loadChapter } from '../src/experiment-map/chapter/source.ts'

const ROOT = resolve(import.meta.dirname, '..')
const USAGE = 'usage: BOARD_URL=http://127.0.0.1:<port> MANUSCRIPT_ROOT=<scratch thesis folder> node scripts/check-page-bridge.mjs\nUse a disposable verify-manuscript instance. The check writes two cards into its Experiment Map.'
const BASE = (process.env.BOARD_URL ?? '').replace(/\/+$/, '')
const root = process.env.MANUSCRIPT_ROOT ?? ''
const url = URL.parse(BASE)
const PORT = Number(url?.port)
if (!isAbsolute(root) || url?.protocol !== 'http:' || !PORT) {
  console.error(USAGE)
  process.exit(2)
}
if (!['127.0.0.1', 'localhost'].includes(url.hostname) || [3000, 5180].includes(PORT)) {
  console.error(`refusing ${BASE}: use a loopback server on its own port, never the author's server on 3000 or 5180`)
  process.exit(2)
}
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const DEBUG_PORT = 9400 + Math.floor(Math.random() * 400)
const boardEnv = { ...process.env, BOARD_URL: BASE }
delete boardEnv.CANVAS_DIR
delete boardEnv.MANUSCRIPT_DATA_DIR
delete boardEnv.MANUSCRIPT_CACHE_DIR

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const temp = []
const children = []
const tabs = []

class CheckFailed extends Error {}
const fail = (message) => {
  throw new CheckFailed(message)
}
const ok = (message) => console.log(`ok   ${message}`)

function board(...args) {
  const r = spawnSync(process.execPath, ['--no-warnings=ExperimentalWarning', 'scripts/board.ts', ...args], { cwd: ROOT, encoding: 'utf8', env: boardEnv })
  return { code: r.status, out: r.stdout, err: r.stderr }
}

function json(result, what) {
  try {
    return JSON.parse(result.out)
  } catch {
    return fail(`${what}: the CLI did not print JSON (exit ${result.code}): ${result.out}${result.err}`)
  }
}

function start(command, args, options) {
  const child = spawn(command, args, { stdio: 'ignore', ...options })
  children.push(child)
  console.log(`started pid ${child.pid}: chrome`)
  return child
}

async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return
  const gone = new Promise((r) => child.once('exit', r))
  child.kill('SIGTERM')
  const timer = setTimeout(() => child.kill('SIGKILL'), 3000)
  await gone
  clearTimeout(timer)
}

async function until(what, probe, timeout = 10_000) {
  const end = Date.now() + timeout
  for (;;) {
    const value = await probe()
    if (value) return value
    if (Date.now() > end) fail(`timed out: ${what}`)
    await sleep(150)
  }
}

function getJson(url, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
        } catch (e) {
          reject(e)
        }
      })
    })
    req.on('error', reject)
    req.end()
  })
}

async function openTab() {
  const target = await getJson(`http://127.0.0.1:${DEBUG_PORT}/json/new?${BASE}/experiments`, 'PUT')
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((r, e) => {
    ws.addEventListener('open', r, { once: true })
    ws.addEventListener('error', () => e(new Error('could not reach the Chrome tab')), { once: true })
  })
  let seq = 0
  const pending = new Map()
  ws.addEventListener('message', (m) => {
    const msg = JSON.parse(m.data)
    const p = msg.id && pending.get(msg.id)
    if (!p) return
    pending.delete(msg.id)
    if (msg.error) p.rej(new Error(msg.error.message))
    else p.res(msg.result)
  })
  const send = (method, params = {}) => {
    const id = ++seq
    ws.send(JSON.stringify({ id, method, params }))
    return new Promise((res, rej) => pending.set(id, { res, rej }))
  }
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
  const tab = {
    id: target.id,
    async eval(expression) {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
      if (r.exceptionDetails) fail(`page script failed: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`)
      return r.result.value
    },
    async until(what, expression, timeout) {
      return until(what, () => tab.eval(expression), timeout)
    },
    async focus() {
      await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/activate/${target.id}`)
      await tab.eval(`window.dispatchEvent(new Event('focus'))`)
    },
    close: () => ws.close(),
  }
  tabs.push(tab)
  return tab
}

const labelOf = (control) => control.label ?? ''
const inputValue = `document.querySelector('input[aria-label="Search"]')?.value`
const canvas = `document.querySelector('section[aria-label="Canvas"]')`
const dimmedChips = `${canvas}.querySelectorAll('button.opacity-25').length`
const livelyChips = `[...${canvas}.querySelectorAll('button.absolute')].filter((b) => !b.classList.contains('opacity-25')).length`
const sheetText = `document.querySelector('[data-slot="sheet-content"]')?.textContent ?? ''`
const selectedNode = (id) => `!!document.querySelector('.react-flow__node.selected[data-id="${id}"]')`
const boardShown = `!!document.querySelector('.react-flow')`

const profile = mkdtempSync(join(tmpdir(), 'page-bridge-chrome-'))
temp.push(profile)

const IDEA = 'idea-one'
const PROPOSED = 'proposed-two'
const SPEC = {
  repo: 'lorax',
  step: 'train',
  args: ['--epochs', '3'],
  view: 'eeg',
  feature: 'bandpower',
  arm: 'frozen',
  seeds: [0, 1, 2],
  gpu: 'A100',
  timeout_s: 3600,
  cost_estimate_usd: 4.5,
  kill_rule: 'stop if the loss is NaN',
  protocol_sha: 'abc1234',
}

let code = 0
try {
  const response = await fetch(`${BASE}/api/workspace`, { redirect: 'error', signal: AbortSignal.timeout(20_000) })
  const status = response.ok ? await response.json() : null
  if (status?.kind !== 'open' || !status.isolated || status.root !== realpathSync(root)) fail('BOARD_URL does not serve the selected scratch workspace')
  if (board('add-card', '--id', IDEA, '--title', 'Idea one for the bridge', '--lane', 'lorax').code !== 0) fail('could not add the idea card')
  if (board('add-card', '--id', PROPOSED, '--title', 'Proposed two for the bridge', '--lane', 'lorax').code !== 0) fail('could not add the proposed card')
  if (board('set-spec', PROPOSED, '--json', JSON.stringify(SPEC)).code !== 0) fail('could not set the spec')
  const before = json(board('get', '--card', PROPOSED, '--json'), 'get')
  if (before.status !== 'proposed') fail(`expected ${PROPOSED} to start as proposed, got ${before.status}`)

  await until(`the server on ${BASE}`, () => fetch(`${BASE}/api/canvas`).then((r) => r.ok, () => false), 20_000)
  start(CHROME, ['--headless=new', `--remote-debugging-port=${DEBUG_PORT}`, `--user-data-dir=${profile}`, '--no-first-run', '--hide-scrollbars', 'about:blank'])
  await until('Chrome DevTools', () => getJson(`http://127.0.0.1:${DEBUG_PORT}/json/version`).then(Boolean, () => false), 20_000)

  const a = await openTab()
  await a.until('the page to render', `!!document.querySelector('input[aria-label="Search"]')`, 60_000)
  await a.focus()
  const snapshot = await until('page snapshot to succeed', () => {
    const r = board('page', 'snapshot')
    return r.code === 0 ? r : null
  })

  const controls = json(snapshot, 'page snapshot')
  const labels = controls.map(labelOf)
  for (const want of ['View', 'Search', 'Dataset', 'Model', 'Who ran it', 'Status', 'Canvas', 'Show gaps', 'Density']) {
    if (!labels.includes(want)) fail(`snapshot lacks "${want}": ${labels.join(', ')}`)
  }
  const forbidden = labels.filter((l) => /^(approve|revoke|title|question|spec|log|sticky|lane|note|zoom|delete|save|edit)\b/i.test(l))
  if (forbidden.length) fail(`snapshot lists controls that must stay hidden: ${forbidden.join(', ')}`)
  const kinds = new Set(controls.map((c) => c.component))
  for (const kind of kinds) if (!['tabs', 'input', 'select', 'toggle', 'canvas'].includes(kind)) fail(`snapshot lists a "${kind}" control`)
  ok(`snapshot lists ${labels.length} controls and no write control`)

  const view = controls.find((c) => c.label === 'View')
  if (!view.actions.includes('setValue')) fail(`View offers ${view.actions.join(', ')}, not setValue`)
  const set = board('page', 'act', 'View', 'setValue', 'board')
  if (set.code !== 0) fail(`act View setValue board exited ${set.code}: ${set.out}${set.err}`)
  await a.until('the board in the DOM', boardShown)
  ok('View setValue board shows the board')
  if (board('page', 'act', 'View', 'setValue', 'timeline').code !== 0) fail('act View setValue timeline failed')
  await a.until('the timeline in the DOM', `!${boardShown}`)

  const { experiments } = await loadChapter(root)
  if (!experiments.length) fail('the chapter contains no experiments to search for')
  const word = experiments[0].title.split(/\W+/).sort((x, y) => y.length - x.length)[0].toLowerCase()
  await a.until('chips on the timeline', `${livelyChips} > 5`)
  if ((await a.eval(dimmedChips)) !== 0) fail('some chips are dimmed before any search')
  const search = board('page', 'act', 'Search', 'setValue', word)
  if (search.code !== 0) fail(`act Search setValue exited ${search.code}: ${search.out}${search.err}`)
  await a.until(`some chips dimmed by "${word}"`, `${dimmedChips} > 0`)
  if ((await a.eval(livelyChips)) === 0) fail(`search "${word}" dimmed every chip`)
  ok(`Search "${word}" dims the other chips`)
  if (board('page', 'act', 'Search', 'clear').code !== 0) fail('act Search clear failed')
  await a.until('the search to clear', `${dimmedChips} === 0`)

  const ref = `card:${PROPOSED}`
  const open = board('page', 'act', 'Canvas', 'open', ref)
  if (open.code !== 0) fail(`act Canvas open ${ref} exited ${open.code}: ${open.out}${open.err}`)
  await a.until('the card sheet with the card title', `${sheetText}.includes('Proposed two for the bridge')`)
  const during = json(board('page', 'snapshot'), 'snapshot with the sheet open').map(labelOf)
  const leaked = during.filter((l) => /^(approve|revoke|title|question|spec|log)\b/i.test(l))
  if (leaked.length) fail(`snapshot with the sheet open lists: ${leaked.join(', ')}`)
  ok('Canvas open opens the card sheet and the sheet adds no control')
  if (board('page', 'act', 'Canvas', 'close').code !== 0) fail('act Canvas close failed')
  await a.until('the sheet to close', `${sheetText} === ''`)
  ok('Canvas close closes the sheet')
  const show = board('page', 'act', 'Canvas', 'showOnBoard', ref)
  if (show.code !== 0) fail(`act Canvas showOnBoard exited ${show.code}: ${show.out}${show.err}`)
  await a.until(`${ref} selected on the board`, selectedNode(ref))
  ok('Canvas showOnBoard focuses the node on the board')
  if (board('page', 'act', 'Canvas', 'open', 'card:does-not-exist').code === 0) fail('opening a card that does not exist succeeded')

  for (const step of [['Approve', 'press'], ['Approve', 'click'], ['Revoke', 'click'], ['Canvas', 'approve', ref]]) {
    const r = board('page', 'act', ...step)
    if (r.code === 0) fail(`page act ${step.join(' ')} succeeded`)
  }
  const after = json(board('get', '--card', PROPOSED, '--json'), 'get')
  if (after.status !== 'proposed' || after.approval !== null) fail(`the card is ${after.status} with approval ${JSON.stringify(after.approval)} after the approve attempts`)
  ok('every approve attempt fails and the card stays proposed')

  await a.eval('location.reload()')
  await a.until('tab A to reload', `!!document.querySelector('input[aria-label="Search"]')`, 20_000)
  const b = await openTab()
  await b.until('tab B to render', `!!document.querySelector('input[aria-label="Search"]')`, 20_000)
  await a.focus()
  if (board('page', 'act', 'Search', 'setValue', 'alpha').code !== 0) fail('act Search setValue alpha failed')
  await a.until('"alpha" in tab A', `${inputValue} === 'alpha'`)
  if ((await b.eval(inputValue)) !== '') fail('the call for the focused tab A reached tab B')
  await b.focus()
  if (board('page', 'act', 'Search', 'setValue', 'beta').code !== 0) fail('act Search setValue beta failed')
  await b.until('"beta" in tab B', `${inputValue} === 'beta'`)
  if ((await a.eval(inputValue)) !== 'alpha') fail('the call for the focused tab B reached tab A')
  ok('calls go to the tab focused last')

  for (const tab of tabs) tab.close()
  await stop(children[0])
  const gone = await until('the CLI to report no page', () => {
    const r = board('page', 'snapshot')
    return r.code === 4 ? r : null
  })
  ok(`page snapshot exits ${gone.code} after Chrome closes`)
  const guarded = await new Promise((res, rej) => {
    const req = http.request(`${BASE}/api/page/snapshot`, { method: 'POST', headers: { origin: 'http://evil.example', 'content-type': 'application/json' } }, (r) => {
      r.resume()
      res(r.statusCode)
    })
    req.on('error', rej)
    req.end('{}')
  })
  if (guarded !== 403) fail(`a request with an Origin header got ${guarded}, not 403`)
  ok('a request with an Origin header gets 403')
  console.log('all checks passed')
} catch (e) {
  console.error(`FAIL ${e instanceof CheckFailed ? e.message : (e?.stack ?? e)}`)
  code = 1
} finally {
  for (const tab of tabs) tab.close()
  for (const child of children.reverse()) await stop(child)
  for (const path of temp) rmSync(path, { recursive: true, force: true })
}
process.exit(code)
