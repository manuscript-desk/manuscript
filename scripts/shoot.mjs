import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const URL = process.argv[2] ?? 'http://127.0.0.1:3000/experiments'
const OUT = resolve(process.argv[3] ?? join(import.meta.dirname, '../.cache/experiment-map-shots'))
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const PORT = 9400 + Math.floor(Math.random() * 400)

mkdirSync(OUT, { recursive: true })
const profile = mkdtempSync(join(tmpdir(), 'expmap-shoot-'))
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--no-first-run', '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' })
console.log(`chrome pid ${chrome.pid}, profile ${profile}`)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let ws
let seq = 0
const pending = new Map()
const errors = []

function send(method, params = {}) {
  const id = ++seq
  ws.send(JSON.stringify({ id, method, params }))
  return new Promise((res, rej) => pending.set(id, { res, rej }))
}

async function connect() {
  for (let i = 0; i < 50; i++) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
      const page = targets.find((t) => t.type === 'page')
      if (page) return page.webSocketDebuggerUrl
    } catch {}
    await sleep(200)
  }
  throw new Error('Chrome did not start')
}

async function run(js) {
  const r = await send('Runtime.evaluate', { expression: js, awaitPromise: true, returnByValue: true })
  if (r.exceptionDetails) throw new Error(`${js}\n${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`)
  return r.result.value
}

async function size(width, height) {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: width < 600 })
}

async function shot(name) {
  await sleep(400)
  const { data } = await send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(join(OUT, `${name}.png`), Buffer.from(data, 'base64'))
  console.log(`wrote ${name}.png`)
}

const clickText = (sel, text) => `(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => e.textContent.trim().startsWith(${JSON.stringify(text)})); if (!el) throw new Error('no ${sel} starting with ${text}'); el.click(); return true })()`
const sheetScroll = `[...document.querySelectorAll('[data-slot="sheet-content"] *')].find((e) => e.scrollHeight > e.clientHeight && getComputedStyle(e).overflowY === 'auto')`
const press = (key) => `document.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, bubbles: true }))`

async function rendered() {
  for (let i = 0; i < 300; i++) {
    if (await run(`!!document.querySelector('input[aria-label="Search"]')`).catch(() => false)) return
    await sleep(200)
  }
  throw new Error(`${URL} never showed the Search box`)
}

async function load(width, height) {
  await size(width, height)
  await send('Page.navigate', { url: URL })
  await rendered()
  await run('localStorage.clear()')
  await send('Page.navigate', { url: URL })
  await sleep(500)
  await rendered()
}

try {
  ws = new WebSocket(await connect())
  await new Promise((r) => ws.addEventListener('open', r, { once: true }))
  ws.addEventListener('message', (m) => {
    const msg = JSON.parse(m.data)
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) p.rej(new Error(msg.error.message))
      else p.res(msg.result)
    }
    if (msg.method === 'Runtime.exceptionThrown') errors.push(msg.params.exceptionDetails.exception?.description ?? 'exception')
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') errors.push(msg.params.args.map((a) => a.value ?? a.description).join(' '))
  })
  await send('Page.enable')
  await send('Runtime.enable')

  await load(1440, 900)
  await shot('desktop')
  await run(clickText('button', 'Detailed'))
  await shot('timeline-detailed')
  await run(clickText('button', 'Compact'))
  await run(`document.querySelector('button[aria-label="Show gaps"]').click()`)
  await shot('timeline-gaps')
  await run(clickText('button', 'To-do list'))
  await shot('gaps-panel')
  await run(press('Escape'))
  await sleep(300)
  await run(`document.querySelector('button[aria-label="Show gaps"]').click()`)
  await run(clickText('main button', 'IEDNet, weak-link'))
  await run(`${sheetScroll}.scrollTop = 0`)
  await shot('sheet')
  await run(`${sheetScroll}.scrollTop = 99999`)
  await shot('sheet-bottom')
  await size(1440, 2600)
  await run(`(${sheetScroll})?.scrollTo(0, 0)`)
  await shot('sheet-full')
  await size(1440, 900)
  await run(press('Escape'))
  await sleep(300)
  await run(clickText('main button', 'Sequential and richer'))
  await size(1440, 2600)
  await shot('sheet-rerun')
  await size(1440, 900)
  await run(press('Escape'))
  await sleep(300)
  await run(`(() => { const i = document.querySelector('input[aria-label="Search"]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, 'zzzz no match'); i.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
  await shot('timeline-empty')
  await run(`(() => { const i = document.querySelector('input[aria-label="Search"]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, ''); i.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
  await run(`document.querySelector('main [data-timeline-scroll], main .overflow-auto')?.scrollTo({ left: 99999 })`)
  await shot('timeline-end')
  await run(clickText('[role="tab"], button', 'Board'))
  await sleep(800)
  await shot('board')

  await load(472, 772)
  await shot('user-472')
  await load(390, 844)
  await shot('mobile')

  writeFileSync(join(OUT, 'console-errors.json'), JSON.stringify(errors, null, 2))
  console.log(`console errors: ${errors.length}`)
  for (const e of errors.slice(0, 10)) console.log('  ', e.split('\n')[0])
} finally {
  ws?.close()
  chrome.kill('SIGTERM')
  await sleep(500)
  rmSync(profile, { recursive: true, force: true })
  console.log(`stopped chrome ${chrome.pid}, removed ${profile}`)
}
