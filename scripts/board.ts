import { chooseWorkspace, workspace, workspaceStatus } from '../src/lib/workspace/index.ts'
import { insideFolder } from '../src/lib/same-folder.mts'
import { chapterIndex, loadChapter } from '../src/experiment-map/chapter/source.ts'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { parseOps } from '../src/experiment-map/canvas/model.ts'
import { nodeId } from '../src/experiment-map/canvas/types.ts'
import { isRecordedCard, type Card, type Op } from '../src/experiment-map/canvas/types.ts'
import { CanvasError, closeExperimentMaps, experimentMap } from '../src/experiment-map/server/store.ts'

const USAGE = `usage: node scripts/board.ts <command>
  workspace show [--json] | workspace set <absolute-path>
  import <folder> | import --empty
  export <folder>
  get [--card <id>] [--json]
  add-card --id <id> --title <t> --lane <lane> [--question q] [--dataset d] [--model m] [--after <node-id> ...]
  record-external (--file card.json | --json '<json>') [--after <node-id> ...] [--as-json]
  edit-card <id> [--title t] [--lane l] [--question q] [--dataset d] [--model m]
  set-spec <id> (--file spec.json | --json '<json>')
  set-status <id> <verdict>
  link-run <id> (--file run.json | --json '<json>')
  add-note <text> [--card <id>]
  add-lane --id <id> --label <label> [--summary s]
  check
  page snapshot
  page query [--within <label>] [--text <t>] [--kind <k>]
  page act --json '{"steps":[{"ref":"Density","action":"setValue","args":["compact"]}]}'
  page act <ref> <action> [arg ...]
The page commands drive the open /experiments page of the Manuscript server (BOARD_URL, default http://127.0.0.1:3000) and always print JSON.
They need the Manuscript server (open Manuscript, or run npm run dev) and an open /experiments page. They never write the canvas. Each arg of the short form is read as JSON when it parses, else as text.
Add --json to print JSON. Exit codes: 0 ok, 1 invalid or forbidden (page act: a step failed), 2 usage error, 3 conflict, 4 no page open or no server.
For record-external, set-spec, link-run and page act, --json carries the payload, so print JSON with --as-json.`

class Usage extends Error {}

const OPTIONS = {
  json: { type: 'string' },
  file: { type: 'string' },
  card: { type: 'string' },
  id: { type: 'string' },
  title: { type: 'string' },
  lane: { type: 'string' },
  question: { type: 'string' },
  dataset: { type: 'string' },
  model: { type: 'string' },
  label: { type: 'string' },
  summary: { type: 'string' },
  within: { type: 'string' },
  text: { type: 'string' },
  kind: { type: 'string' },
  after: { type: 'string', multiple: true },
  'as-json': { type: 'boolean' },
} as const

interface Values {
  json?: string
  file?: string
  card?: string
  id?: string
  title?: string
  lane?: string
  question?: string
  dataset?: string
  model?: string
  label?: string
  summary?: string
  within?: string
  text?: string
  kind?: string
  after?: string[]
}

const PAYLOAD_COMMANDS = new Set(['record-external', 'set-spec', 'link-run', 'page'])

function parse(command: string, argv: string[]) {
  const payloadFlag = PAYLOAD_COMMANDS.has(command)
  const options = payloadFlag ? OPTIONS : { ...OPTIONS, json: { type: 'boolean' } as const }
  try {
    const { values, positionals } = parseArgs({ args: argv, options, allowPositionals: true, strict: true })
    const asJson = payloadFlag ? values['as-json'] === true : values.json === true
    return { values: values as unknown as Values, positionals, asJson }
  } catch (e) {
    throw new Usage((e as Error).message)
  }
}

function payload(values: Values, what: string): unknown {
  if ((values.json === undefined) === (values.file === undefined)) throw new Usage(`${what}: give exactly one of --file or --json`)
  try {
    return JSON.parse(values.file !== undefined ? fs.readFileSync(values.file, 'utf8') : (values.json as string))
  } catch {
    throw new Usage(`${what}: could not read JSON`)
  }
}

const need = (v: string | undefined, flag: string) => {
  if (v === undefined) throw new Usage(`missing ${flag}`)
  return v
}
const defined = (o: Record<string, string | undefined>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined))
const one = (positionals: string[], what: string) => {
  if (positionals.length !== 1) throw new Usage(`expected ${what}`)
  return positionals[0]
}

function line(c: Card): string {
  if (isRecordedCard(c)) return `${c.id}  [${c.status}]  ${c.lane}  ${c.title} (Recorded externally, ${c.completedOn})`
  const runs = c.runs.length ? `, ${c.runs.length} run${c.runs.length === 1 ? '' : 's'}` : ''
  return `${c.id}  [${c.status}]  ${c.lane}  ${c.title}${runs}`
}

function describe(c: Card): string {
  const out = [line(c)]
  if (c.question) out.push(`  question: ${c.question}`)
  if (c.dataset || c.model) out.push(`  dataset: ${c.dataset || '-'}  model: ${c.model || '-'}`)
  if (isRecordedCard(c)) {
    out.push(`  summary: ${c.summary}`, `  evidence: ${c.evidence.repo} ${c.evidence.sha ?? '(no SHA)'} ${c.evidence.results_path}`,
      `  metrics: ${JSON.stringify(c.evidence.metrics)}`, `  counts: ${JSON.stringify(c.evidence.counts)}`)
  } else {
    if (c.spec) out.push(`  spec: ${c.spec.step} ${c.spec.args.join(' ')} (seeds ${c.spec.seeds.join(',')}, ${c.spec.gpu}, kill: ${c.spec.kill_rule})`)
    out.push(`  approval: ${c.approval ? `${c.approval.at} by ${c.approval.by}` : 'none'}`)
    for (const r of c.runs) out.push(`  run ${r.app_id} [${r.outcome}] ${r.results_path}`)
  }
  for (const l of c.log.slice(-5)) out.push(`  log ${l.at} ${l.by}: ${l.text}`)
  return out.join('\n')
}

async function write(ops: Op[], asJson: boolean, cardId: string | undefined, message: string): Promise<number> {
  const parsed = parseOps(ops)
  if (!parsed.ok) return fail(parsed.errors, 1)
  const res = await experimentMap(workspace()).commit(parsed.ops, 'agent')
  if (!res.ok) return fail(res.errors, res.code === 'conflict' ? 3 : 1)
  const card = cardId ? res.canvas.cards.find((c) => c.id === cardId) : undefined
  if (asJson) console.log(JSON.stringify(card ?? { ...res.snapshot }, null, 2))
  else console.log(message)
  return 0
}

function fail(errors: string[], code: number): number {
  for (const e of errors) console.error(e)
  return code
}

const PAGE_TOOLS = new Set(['snapshot', 'query', 'act'])
const NO_PAGE = 'No board page is open, or the Manuscript server is not running. Open Manuscript, or run npm run dev, and open /experiments.'

const jsonOrText = (arg: string): unknown => {
  try {
    return JSON.parse(arg)
  } catch {
    return arg
  }
}

function pageInput(tool: string, values: Values, rest: string[]): unknown {
  if (tool === 'snapshot') {
    if (rest.length) throw new Usage('page snapshot takes no arguments')
    return {}
  }
  if (tool === 'query') {
    if (rest.length) throw new Usage('page query takes only flags')
    return defined({ within: values.within, text: values.text, kind: values.kind })
  }
  if (values.json !== undefined) {
    if (rest.length) throw new Usage('page act: give --json or <ref> <action>, not both')
    return payload(values, 'page act')
  }
  if (rest.length < 2) throw new Usage('page act: give --json or <ref> <action> [arg ...]')
  const [ref, action, ...args] = rest
  return { steps: [{ ref, action, args: args.map(jsonOrText) }] }
}

function postJson(url: string, data: string): Promise<{ status: number; body: { output?: unknown; error?: string } }> {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => chunks.push(c))
      res.on('end', () => {
        let body = {}
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        } catch {}
        resolve({ status: res.statusCode ?? 0, body })
      })
    })
    req.on('error', reject)
    req.end(data)
  })
}

async function page(values: Values, positionals: string[]): Promise<number> {
  const [tool, ...rest] = positionals
  if (!tool || !PAGE_TOOLS.has(tool)) throw new Usage('page: expected snapshot, query or act')
  const input = pageInput(tool, values, rest)
  const base = (process.env.BOARD_URL ?? 'http://127.0.0.1:3000').replace(/\/+$/, '')
  let res: { status: number; body: { output?: unknown; error?: string } }
  try {
    res = await postJson(`${base}/api/page/${tool}`, JSON.stringify(input))
  } catch {
    return fail([NO_PAGE], 4)
  }
  const { body } = res
  if (res.status === 503) return fail([body.error ?? NO_PAGE, 'Open Manuscript, or run npm run dev, and open /experiments.'], 4)
  if (res.status !== 200) return fail([body.error ?? `the server answered ${res.status}`], 1)
  console.log(JSON.stringify(body.output, null, 2))
  return tool === 'act' && (body.output as { ok?: boolean } | null)?.ok === false ? 1 : 0
}

async function run(argv: string[]): Promise<number> {
  const [command, ...rest] = argv
  if (!command || command === '--help' || command === 'help') {
    console.log(USAGE)
    return command ? 0 : 2
  }
  if (command === 'workspace') {
    if (rest[0] === 'show' && (rest.length === 1 || (rest.length === 2 && rest[1] === '--json'))) {
      const status = workspaceStatus()
      const layout = status.kind === 'open' ? workspace() : null
      console.log(JSON.stringify(layout ? { ...status, dataDir: layout.dataDir, cacheDir: layout.cacheDir } : status, null, 2))
      return status.kind === 'open' ? 0 : 1
    }
    if (rest.length !== 2 || rest[0] !== 'set') throw new Usage('workspace: expected show or set <absolute-path>')
    const result = chooseWorkspace(rest[1])
    if (!result.ok) return fail([result.detail], 1)
    console.log(result.opens === 'now' ? result.root : `Opens at next start: ${result.root}`)
    return 0
  }
  if (command === 'import') {
    const folder = one(rest, '<folder> or --empty')
    const snapshot = await experimentMap(workspace()).restore(folder === '--empty' ? { kind: 'empty' } : { kind: 'folder', dir: path.resolve(folder) })
    console.log(`Imported ${snapshot.cards.length} cards.`)
    return 0
  }
  if (command === 'export') {
    const dest = path.resolve(one(rest, '<folder>'))
    const ws = workspace()
    if (insideFolder(dest, ws.cacheDir) || insideFolder(ws.cacheDir, dest)) throw new Usage('Choose a separate export folder.')
    const parent = fs.realpathSync(path.dirname(dest))
    const target = path.join(parent, path.basename(dest))
    for (const reserved of [path.join(ws.root, 'manuscript/canvas'), ws.dataDir]) {
      if (target === reserved || target.startsWith(reserved + path.sep)) throw new Usage('Choose a separate export folder.')
    }
    const files = await experimentMap(ws).exportFiles()
    const existing = fs.lstatSync(target, { throwIfNoEntry: false })
    if (existing && (!existing.isDirectory() || fs.readdirSync(target).length)) return fail(['Choose a new or empty export folder.'], 1)
    const stage = fs.mkdtempSync(path.join(parent, '.canvas-export-'))
    try {
      fs.mkdirSync(path.join(stage, 'cards'))
      for (const file of files) fs.writeFileSync(path.join(stage, file.path), file.text, { flag: 'wx', mode: 0o600 })
      fs.renameSync(stage, target)
    } finally { fs.rmSync(stage, { recursive: true, force: true }) }
    console.log(target)
    return 0
  }
  const { values, positionals, asJson } = parse(command, rest)
  switch (command) {
    case 'get': {
      const ws = workspace()
      const canvas = await experimentMap(ws).read()
      if (values.card !== undefined) {
        const c = canvas.cards.find((x) => x.id === values.card)
        if (!c) return fail([`card does not exist`], 1)
        console.log(asJson ? JSON.stringify(c, null, 2) : describe(c))
        return 0
      }
      if (asJson) console.log(JSON.stringify(canvas, null, 2))
      else {
        console.log(`Workspace: ${ws.root}`)
        const { experimentIds, chapterLaneIds } = chapterIndex(await loadChapter(ws.root))
        const { board, cards } = canvas
        console.log(`board: ${board.lanes.length} extra lanes, ${board.hidden.length} hidden experiments, ${board.stickies.length} stickies, ${board.edges.length} edges`)
        console.log(`chapter experiments: ${experimentIds.size}; chapter lanes: ${[...chapterLaneIds].join(', ')}`)
        for (const l of board.lanes) console.log(`lane ${l.id}: ${l.label}`)
        console.log(`cards: ${cards.length}`)
        for (const c of cards) console.log(`  ${line(c)}`)
      }
      return 0
    }
    case 'record-external': {
      const after = values.after?.length ? [...new Set(values.after)] : undefined
      const raw = { op: 'record-external' as const, card: payload(values, command), ...(after ? { after } : {}) }
      const parsed = parseOps([raw])
      if (!parsed.ok) return fail(parsed.errors, 1)
      const id = (parsed.ops[0] as Extract<Op, { op: 'record-external' }>).card.id
      return write(parsed.ops, asJson, id, `Recorded externally: ${id}`)
    }
    case 'add-card': {
      const raw = { op: command, card: { id: need(values.id, '--id'), title: need(values.title, '--title'), lane: need(values.lane, '--lane'), ...defined({ question: values.question, dataset: values.dataset, model: values.model }) } }
      const parsed = parseOps([raw])
      if (!parsed.ok) return fail(parsed.errors, 1)
      const ops = parsed.ops
      const id = (ops[0] as Extract<Op, { op: 'add-card' }>).card.id
      for (const after of new Set(values.after ?? [])) {
        ops.push({ op: 'add-edge', edge: { id: `xy-edge__${after}-${nodeId.card(id)}`, source: after, target: nodeId.card(id), sourceHandle: null, targetHandle: null, label: '' } })
      }
      return write(ops, asJson, id, `added card ${id}`)
    }
    case 'edit-card': {
      const id = one(positionals, '<id>')
      const fields = Object.fromEntries((['title', 'lane', 'question', 'dataset', 'model'] as const).filter((k) => values[k] !== undefined).map((k) => [k, values[k]]))
      if (Object.keys(fields).length === 0) throw new Usage('edit-card: give at least one field')
      return write([{ op: 'edit-card', id, fields }], asJson, id, `edited card ${id}`)
    }
    case 'set-spec': {
      const id = one(positionals, '<id>')
      return write([{ op: 'set-spec', id, spec: payload(values, 'set-spec') as never }], asJson, id, `spec set on ${id}; waiting for approval on the board`)
    }
    case 'set-status': {
      if (positionals.length !== 2) throw new Usage('expected <id> <verdict>')
      const [id, status] = positionals
      return write([{ op: 'set-status', id, status: status as never }], asJson, id, `${id} is now ${status}`)
    }
    case 'link-run': {
      const id = one(positionals, '<id>')
      return write([{ op: 'link-run', id, run: payload(values, 'link-run') as never }], asJson, id, `run linked to ${id}`)
    }
    case 'add-note': {
      const text = one(positionals, '<text>')
      if (values.card !== undefined) return write([{ op: 'log', id: values.card, text }], asJson, values.card, `noted on ${values.card}`)
      const id = `n-${randomBytes(4).toString('hex')}`
      return write([{ op: 'add-sticky', id, text, tint: 'yellow' }], asJson, undefined, `added sticky ${id}`)
    }
    case 'add-lane': {
      const lane = { id: need(values.id, '--id'), label: need(values.label, '--label'), summary: values.summary ?? '' }
      return write([{ op: 'add-lane', lane }], asJson, undefined, `added lane ${lane.id}`)
    }
    case 'page':
      return page(values, positionals)
    case 'check': {
      await experimentMap(workspace()).read()
      console.log('canvas ok')
      return 0
    }
    default:
      throw new Usage('unknown command')
  }
}

run(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code
  },
  (e: unknown) => {
    if (e instanceof Usage) {
      console.error(e.message)
      console.error(USAGE)
      process.exitCode = 2
      return
    }
    console.error(e instanceof CanvasError ? e.errors.join('\n') : (e as Error).message)
    process.exitCode = 1
  },
).finally(closeExperimentMaps)
