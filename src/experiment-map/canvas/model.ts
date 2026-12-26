import { privacyErrors, safeKey, safeRelativePath, STRING_LIMIT } from './privacy.ts'
export { privacyErrors } from './privacy.ts'
import {
  CANVAS_VERSION,
  CARD_STATUSES,
  ID_PATTERN,
  RECORDED_VERDICTS,
  isRecordedCard,
  RUN_OUTCOMES,
  TINTS,
  VERDICTS,
  nodeId,
} from './types.ts'
import type { Board, Canvas, Card, Op, OpContext, OpResult, PlannedCard, RecordedCard, Run, Spec } from './types.ts'

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`
  }
  return JSON.stringify(value)
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export function specHash(spec: Spec): Promise<string> {
  return sha256Hex(canonicalJson(spec))
}

type Rec = Record<string, unknown>

const EDGE_ID = /^[A-Za-z0-9:_-]{1,200}$/
const NODE_PREFIXES = ['exp:', 'card:', 'sticky:'] as const
const HASH = /^[0-9a-f]{64}$/
const PROTOCOL_SHA = /^[0-9a-f]{7,40}$/


export function emptyBoard(): Board {
  return { version: CANVAS_VERSION, lanes: [], hidden: [], layout: {}, stickies: [], edges: [] }
}

export function canvasRev(canvas: Canvas): Promise<string> {
  const cards = [...canvas.cards].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return sha256Hex(canonicalJson({ board: canvas.board, cards }))
}

const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v)
const isStr = (v: unknown): v is string => typeof v === 'string'
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v)
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const isId = (v: unknown): v is string => isStr(v) && ID_PATTERN.test(v)
const q = (id: unknown) => (isId(id) ? `"${safeKey(id)}"` : '(invalid id)')
const clone = <T,>(v: T): T => structuredClone(v)

function keysExactly(v: Rec, required: readonly string[], optional: readonly string[], path: string, errors: string[]) {
  for (const k of required) if (!(k in v)) errors.push(`${path}: missing field ${k}`)
  for (const k of Object.keys(v)) if (!required.includes(k) && !optional.includes(k)) errors.push(`${path}: unexpected field`)
}

const SPEC_KEYS = ['repo', 'step', 'args', 'view', 'feature', 'arm', 'seeds', 'gpu', 'timeout_s', 'cost_estimate_usd', 'kill_rule', 'protocol_sha'] as const
const SPEC_STRINGS = ['repo', 'step', 'view', 'feature', 'arm', 'gpu', 'kill_rule'] as const

function specErrors(spec: unknown, path: string): string[] {
  if (!isRec(spec)) return [`${path}: spec must be an object`]
  const errors: string[] = []
  keysExactly(spec, SPEC_KEYS, [], path, errors)
  for (const k of SPEC_STRINGS) if (k in spec && (!isStr(spec[k]) || spec[k] === '')) errors.push(`${path}.${k}: must be a non-empty string`)
  if ('args' in spec && !(Array.isArray(spec.args) && spec.args.every(isStr))) errors.push(`${path}.args: must be an array of strings`)
  if ('seeds' in spec) {
    const s = spec.seeds
    if (!Array.isArray(s) || s.length === 0 || !s.every((n) => isInt(n) && n >= 0) || new Set(s).size !== s.length)
      errors.push(`${path}.seeds: must be a non-empty array of distinct non-negative integers`)
  }
  if ('timeout_s' in spec && !(isInt(spec.timeout_s) && spec.timeout_s >= 1 && spec.timeout_s <= 86400)) errors.push(`${path}.timeout_s: must be an integer from 1 to 86400`)
  if ('cost_estimate_usd' in spec && !(isNum(spec.cost_estimate_usd) && spec.cost_estimate_usd >= 0)) errors.push(`${path}.cost_estimate_usd: must be a finite number of at least 0`)
  if ('protocol_sha' in spec && !(isStr(spec.protocol_sha) && PROTOCOL_SHA.test(spec.protocol_sha))) errors.push(`${path}.protocol_sha: must be 7 to 40 lower-case hex characters`)
  return errors
}

const RUN_KEYS = ['sha', 'app_id', 'spec_hash', 'started', 'finished', 'outcome', 'results_path', 'metrics', 'counts'] as const

function runErrors(run: unknown, path: string): string[] {
  if (!isRec(run)) return [`${path}: run must be an object`]
  const errors: string[] = []
  keysExactly(run, RUN_KEYS, [], path, errors)
  for (const k of ['sha', 'app_id', 'started', 'results_path'] as const) if (k in run && (!isStr(run[k]) || run[k] === '')) errors.push(`${path}.${k}: must be a non-empty string`)
  if ('spec_hash' in run && !(isStr(run.spec_hash) && HASH.test(run.spec_hash))) errors.push(`${path}.spec_hash: must be a sha256 hex string`)
  if ('finished' in run && run.finished !== null && !isStr(run.finished)) errors.push(`${path}.finished: must be a string or null`)
  if ('outcome' in run) {
    if (!(RUN_OUTCOMES as readonly unknown[]).includes(run.outcome)) errors.push(`${path}.outcome: not a known outcome`)
    else if ('finished' in run && (run.finished === null) !== (run.outcome === 'running')) errors.push(`${path}: finished must be null exactly when the outcome is running`)
  }
  for (const k of ['metrics', 'counts'] as const) {
    if (!(k in run)) continue
    const m = run[k]
    if (!isRec(m)) errors.push(`${path}.${k}: must be an object of numbers`)
    else for (const [key, v] of Object.entries(m)) if (!isNum(v)) errors.push(`${path}.${k}.${safeKey(key)}: must be a finite number`)
  }
  return errors
}

function laneErrors(lane: unknown, path: string): string[] {
  if (!isRec(lane)) return [`${path}: lane must be an object`]
  const errors: string[] = []
  keysExactly(lane, ['id', 'label', 'summary'], [], path, errors)
  if ('id' in lane && !isId(lane.id)) errors.push(`${path}.id: not a valid id`)
  if ('label' in lane && !(isStr(lane.label) && lane.label.length >= 1 && lane.label.length <= 60)) errors.push(`${path}.label: must be 1 to 60 characters`)
  if ('summary' in lane && !(isStr(lane.summary) && lane.summary.length <= 300)) errors.push(`${path}.summary: must be at most 300 characters`)
  return errors
}

function edgeErrors(edge: unknown, path: string): string[] {
  if (!isRec(edge)) return [`${path}: edge must be an object`]
  const errors: string[] = []
  keysExactly(edge, ['id', 'source', 'target', 'sourceHandle', 'targetHandle', 'label'], [], path, errors)
  if ('id' in edge && !(isStr(edge.id) && EDGE_ID.test(edge.id))) errors.push(`${path}.id: not a valid edge id`)
  for (const k of ['source', 'target'] as const) if (k in edge && !validNodeId(edge[k])) errors.push(`${path}.${k}: not a valid node id`)
  for (const k of ['sourceHandle', 'targetHandle'] as const) if (k in edge && edge[k] !== null && !isStr(edge[k])) errors.push(`${path}.${k}: must be a string or null`)
  if ('label' in edge && !isStr(edge.label)) errors.push(`${path}.label: must be a string`)
  return errors
}

function validNodeId(v: unknown): v is string {
  if (!isStr(v)) return false
  const prefix = NODE_PREFIXES.find((p) => v.startsWith(p))
  return prefix !== undefined && ID_PATTERN.test(v.slice(prefix.length))
}

function stickyErrors(s: unknown, path: string): string[] {
  if (!isRec(s)) return [`${path}: sticky must be an object`]
  const errors: string[] = []
  keysExactly(s, ['id', 'text', 'tint'], [], path, errors)
  if ('id' in s && !isId(s.id)) errors.push(`${path}.id: not a valid id`)
  if ('text' in s && !isStr(s.text)) errors.push(`${path}.text: must be a string`)
  if ('tint' in s && !(TINTS as readonly unknown[]).includes(s.tint)) errors.push(`${path}.tint: not a known tint`)
  return errors
}

const COMMON_KEYS = ['id', 'title', 'lane', 'status', 'question', 'dataset', 'model', 'log', 'created', 'updated']
const RECORDED_FIELDS = ['completedOn', 'summary', 'evidence']
const PLANNED_KEYS = [...COMMON_KEYS, 'spec', 'approval', 'runs']
const RECORDED_KEYS = [...COMMON_KEYS, 'kind', ...RECORDED_FIELDS]

function recordedErrors(card: Rec, path: string): string[] {
  const errors: string[] = []
  if (!(RECORDED_VERDICTS as readonly unknown[]).includes(card.status)) errors.push(`${path}.status: not a recorded verdict`)
  const d = card.completedOn
  if (!isStr(d) || !/^\d{4}-\d{2}-\d{2}$/.test(d) || !Number.isFinite(Date.parse(d)) || new Date(d).toISOString().slice(0, 10) !== d)
    errors.push(`${path}.completedOn: must be a calendar date in YYYY-MM-DD format`)
  if (!isStr(card.summary) || !card.summary.trim() || card.summary.length > STRING_LIMIT) errors.push(`${path}.summary: must be 1 to ${STRING_LIMIT} characters`)
  const ev = card.evidence
  if (!isRec(ev)) return [...errors, `${path}.evidence: must be an object`]
  const at = path + '.evidence'
  keysExactly(ev, ['repo', 'sha', 'results_path', 'metrics', 'counts'], [], at, errors)
  if (!isStr(ev.repo) || ev.repo.length > 128 || !safeRelativePath(ev.repo)) errors.push(`${at}.repo: must be a safe repository name of 1 to 128 characters`)
  if (ev.sha !== null && !(isStr(ev.sha) && PROTOCOL_SHA.test(ev.sha))) errors.push(`${at}.sha: must be null or 7 to 40 lower-case hex characters`)
  if (!isStr(ev.results_path) || !safeRelativePath(ev.results_path)) errors.push(`${at}.results_path: must be a safe relative path`)
  for (const key of ['metrics', 'counts']) {
    if (!isRec(ev[key]) || !Object.values(ev[key]).every(key === 'counts' ? isInt : isNum)) errors.push(`${at}.${key}: invalid measurements`)
  }
  return errors
}

function cardErrors(card: unknown, path: string): string[] {
  if (!isRec(card)) return [`${path}: card must be an object`]
  const errors: string[] = []
  const recorded = card.kind === 'recorded'
  keysExactly(card, recorded ? RECORDED_KEYS : PLANNED_KEYS, [], path, errors)
  if (recorded) errors.push(...recordedErrors(card, path))
  if (!isId(card.lane)) errors.push(`${path}.lane: not a valid lane id`)
  if ('id' in card && !isId(card.id)) errors.push(`${path}.id: not a valid id`)
  if ('title' in card && !(isStr(card.title) && card.title.length >= 1 && card.title.length <= 120)) errors.push(`${path}.title: must be 1 to 120 characters`)
  for (const k of ['lane', 'question', 'dataset', 'model', 'created', 'updated'] as const) if (k in card && !isStr(card[k])) errors.push(`${path}.${k}: must be a string`)
  if ('status' in card && !(CARD_STATUSES as readonly unknown[]).includes(card.status)) errors.push(`${path}.status: not a known status`)
  if ('spec' in card && card.spec !== null) errors.push(...specErrors(card.spec, `${path}.spec`))
  if ('approval' in card && card.approval !== null) {
    const a = card.approval
    if (!isRec(a)) errors.push(`${path}.approval: must be an object or null`)
    else {
      keysExactly(a, ['at', 'by', 'via', 'spec_hash'], [], `${path}.approval`, errors)
      if (!isStr(a.at)) errors.push(`${path}.approval.at: must be a string`)
      if (a.by !== 'author' || a.via !== 'board-button') errors.push(`${path}.approval: by and via are fixed values`)
      if (!(isStr(a.spec_hash) && HASH.test(a.spec_hash))) errors.push(`${path}.approval.spec_hash: must be a sha256 hex string`)
    }
  }
  if ('runs' in card) {
    if (!Array.isArray(card.runs)) errors.push(`${path}.runs: must be an array`)
    else card.runs.forEach((r, i) => errors.push(...runErrors(r, `${path}.runs[${i}]`)))
  }
  if ('log' in card) {
    if (!Array.isArray(card.log)) errors.push(`${path}.log: must be an array`)
    else
      card.log.forEach((e, i) => {
        const p = `${path}.log[${i}]`
        if (!isRec(e)) return void errors.push(`${p}: must be an object`)
        keysExactly(e, ['at', 'by', 'text'], [], p, errors)
        if (!isStr(e.at) || !isStr(e.text)) errors.push(`${p}: at and text must be strings`)
        if (e.by !== 'agent' && e.by !== 'author') errors.push(`${p}.by: must be agent or author`)
      })
  }
  return errors
}

export function schemaErrors(canvas: unknown): string[] {
  if (!isRec(canvas) || !isRec(canvas.board) || !Array.isArray(canvas.cards)) return ['canvas: must have a board and a cards array']
  const errors: string[] = []
  const b = canvas.board
  keysExactly(b, ['version', 'lanes', 'hidden', 'layout', 'stickies', 'edges'], [], 'board', errors)
  if (b.version !== CANVAS_VERSION) errors.push('board.version: unsupported version')
  const lanes = Array.isArray(b.lanes) ? b.lanes : (errors.push('board.lanes: must be an array'), [])
  const hidden = Array.isArray(b.hidden) ? b.hidden : (errors.push('board.hidden: must be an array'), [])
  const stickies = Array.isArray(b.stickies) ? b.stickies : (errors.push('board.stickies: must be an array'), [])
  const edges = Array.isArray(b.edges) ? b.edges : (errors.push('board.edges: must be an array'), [])
  const layout = isRec(b.layout) ? b.layout : (errors.push('board.layout: must be an object'), {})

  const laneIds = new Set<string>()
  lanes.forEach((l, i) => {
    errors.push(...laneErrors(l, `board.lanes[${i}]`))
    if (isRec(l) && isId(l.id)) {
      if (laneIds.has(l.id)) errors.push(`board.lanes[${i}].id: clashes with another lane`)
      laneIds.add(l.id)
    }
  })
  const hiddenSet = new Set<string>()
  hidden.forEach((h, i) => {
    if (!isId(h)) errors.push(`board.hidden[${i}]: not a valid experiment id`)
    else if (hiddenSet.has(h)) errors.push(`board.hidden[${i}]: listed twice`)
    else hiddenSet.add(h)
  })
  const nodes = new Set<string>()
  const hasNode = (id: string) => id.startsWith('exp:') ? !hiddenSet.has(id.slice(4)) : nodes.has(id)
  const cardIds = new Set<string>()
  canvas.cards.forEach((c, i) => {
    errors.push(...cardErrors(c, `cards[${i}]`))
    if (!isRec(c) || !isId(c.id)) return
    if (cardIds.has(c.id)) errors.push(`cards[${i}].id: duplicate card id`)
    cardIds.add(c.id)
    nodes.add(nodeId.card(c.id))
  })
  const stickyIds = new Set<string>()
  stickies.forEach((s, i) => {
    errors.push(...stickyErrors(s, `board.stickies[${i}]`))
    if (!isRec(s) || !isId(s.id)) return
    if (stickyIds.has(s.id)) errors.push(`board.stickies[${i}].id: duplicate sticky id`)
    stickyIds.add(s.id)
    nodes.add(nodeId.sticky(s.id))
  })
  for (const [key, p] of Object.entries(layout)) {
    const where = validNodeId(key) && safeKey(key.slice(key.indexOf(':') + 1)) !== '(key)' ? `board.layout.${key}` : 'board.layout.(key)'
    if (!validNodeId(key) || !hasNode(key)) errors.push(`${where}: not a node on the board`)
    if (!(isRec(p) && isInt(p.x) && isInt(p.y) && Object.keys(p).length === 2)) errors.push(`${where}: must be {x, y} with integers`)
  }
  const edgeIds = new Set<string>()
  edges.forEach((e, i) => {
    const path = `board.edges[${i}]`
    errors.push(...edgeErrors(e, path))
    if (!isRec(e)) return
    if (isStr(e.id)) {
      if (edgeIds.has(e.id)) errors.push(`${path}.id: duplicate edge id`)
      edgeIds.add(e.id)
    }
    for (const k of ['source', 'target'] as const) if (validNodeId(e[k]) && !hasNode(e[k])) errors.push(`${path}.${k}: not a node on the board`)
  })
  return errors
}

export async function integrityErrors(canvas: Canvas): Promise<string[]> {
  const errors: string[] = []
  for (const card of canvas.cards) {
    if (isRecordedCard(card)) continue
    const at = `cards/${safeKey(card.id)}`
    const { spec, approval, runs, status } = card
    const unfinished = runs.filter((r) => r.finished === null).length
    const finished = runs.length - unfinished
    if (approval) {
      if (!spec) errors.push(`${at}: an approval needs a spec`)
      else if (approval.spec_hash !== (await specHash(spec))) errors.push(`${at}: the approval does not match the spec on the card`)
    }
    if (status === 'idea' && (spec || approval)) errors.push(`${at}: an idea has no spec and no approval`)
    if (status === 'proposed' && (!spec || approval)) errors.push(`${at}: a proposed card needs a spec and has no approval`)
    if (status === 'approved' && !approval) errors.push(`${at}: an approved card needs an approval`)
    if (status === 'running' && (!approval || unfinished === 0)) errors.push(`${at}: a running card needs an approval and an unfinished run`)
    if (['open', 'pass', 'fail', 'void'].includes(status) && (!approval || finished === 0 || unfinished > 0))
      errors.push(`${at}: a card that is ${status} needs an approval, a finished run and no unfinished run`)
    if (new Set(runs.map((r) => r.app_id)).size !== runs.length) errors.push(`${at}: run app ids must be unique`)
  }
  return errors
}

const OP_SHAPES: Record<string, { required: readonly string[]; optional?: readonly string[] }> = {
  move: { required: ['node', 'x', 'y'] },
  'show-experiment': { required: ['experimentId'] },
  'hide-experiment': { required: ['experimentId'] },
  'add-sticky': { required: ['id', 'text', 'tint'] },
  'edit-sticky': { required: ['id'], optional: ['text', 'tint'] },
  'delete-sticky': { required: ['id'] },
  'add-edge': { required: ['edge'] },
  'label-edge': { required: ['id', 'label'] },
  'delete-edge': { required: ['id'] },
  'add-lane': { required: ['lane'] },
  'reset-board': { required: [] },
  'add-card': { required: ['card'] },
  'record-external': { required: ['card'], optional: ['after'] },
  'edit-card': { required: ['id', 'fields'] },
  'set-spec': { required: ['id', 'spec'] },
  approve: { required: ['id', 'spec_hash'] },
  revoke: { required: ['id'] },
  'set-status': { required: ['id', 'status'] },
  'link-run': { required: ['id', 'run'] },
  log: { required: ['id', 'text'] },
}
const CARD_FIELD_KEYS = ['title', 'lane', 'question', 'dataset', 'model'] as const

function opErrors(op: unknown, path: string): string[] {
  if (!isRec(op) || !isStr(op.op) || !Object.hasOwn(OP_SHAPES, op.op)) return [`${path}: not a known op`]
  const shape = OP_SHAPES[op.op]
  const errors: string[] = []
  const name = `${path} ${op.op}`
  const body: Rec = { ...op }
  delete body.op
  keysExactly(body, shape.required, shape.optional ?? [], name, errors)
  if (errors.length) return errors
  const need = (ok: boolean, what: string) => ok || errors.push(`${name}: ${what}`)
  if ('id' in op) need(isStr(op.id), 'id must be a string')
  switch (op.op) {
    case 'move':
      need(isStr(op.node), 'node must be a string')
      need(isNum(op.x) && isNum(op.y), 'x and y must be finite numbers')
      break
    case 'show-experiment':
    case 'hide-experiment':
      need(isStr(op.experimentId), 'experimentId must be a string')
      break
    case 'add-sticky':
    case 'edit-sticky':
      need(!('text' in op) || isStr(op.text), 'text must be a string')
      need(!('tint' in op) || (TINTS as readonly unknown[]).includes(op.tint), 'tint is not known')
      break
    case 'add-edge':
      errors.push(...edgeErrors(op.edge, `${name} edge`))
      break
    case 'label-edge':
    case 'log':
      need(isStr(op.label ?? op.text), 'text must be a string')
      break
    case 'add-lane':
      errors.push(...laneErrors(op.lane, `${name} lane`))
      break
    case 'record-external':
    case 'add-card': {
      const c = op.card
      if (!isRec(c)) return [`${name}: card must be an object`]
      const recorded = op.op === 'record-external'
      keysExactly(c, ['id', 'title', 'lane', ...(recorded ? ['status', ...RECORDED_FIELDS] : [])], ['question', 'dataset', 'model'], `${name} card`, errors)
      if (recorded) {
        errors.push(...recordedErrors(c, name))
        if ('after' in op) need(Array.isArray(op.after) && op.after.every(validNodeId), 'after must be an array of valid node ids')
      }
      for (const k of [...CARD_FIELD_KEYS, 'id']) need(!(k in c) || isStr(c[k]), `card.${k} must be a string`)
      break
    }
    case 'edit-card': {
      const f = op.fields
      if (!isRec(f)) return [`${name}: fields must be an object`]
      keysExactly(f, [], CARD_FIELD_KEYS, `${name} fields`, errors)
      for (const k of CARD_FIELD_KEYS) need(!(k in f) || isStr(f[k]), `fields.${k} must be a string`)
      break
    }
    case 'set-spec':
      errors.push(...specErrors(op.spec, `${name} spec`))
      break
    case 'approve':
      need(isStr(op.spec_hash), 'spec_hash must be a string')
      break
    case 'set-status':
      need((VERDICTS as readonly unknown[]).includes(op.status), 'status is not a verdict')
      break
    case 'link-run':
      errors.push(...runErrors(op.run, `${name} run`))
      break
  }
  return errors
}

export function parseOps(raw: unknown): { ok: true; ops: Op[] } | { ok: false; errors: string[] } {
  if (!Array.isArray(raw)) return { ok: false, errors: ['ops: must be an array'] }
  if (raw.length === 0) return { ok: false, errors: ['ops: must not be empty'] }
  const errors = raw.flatMap((op, i) => opErrors(op, `ops[${i}]`))
  return errors.length ? { ok: false, errors } : { ok: true, ops: raw as Op[] }
}

const AGENT_ONLY = new Set(['set-spec', 'set-status', 'link-run', 'record-external'])
const BROWSER_ONLY = new Set(['approve', 'revoke'])

type Fail = { code: 'invalid' | 'conflict' | 'forbidden'; message: string }
const fail = (message: string, code: Fail['code'] = 'invalid'): Fail => ({ code, message })

async function applyOne(c: Canvas, op: Op, ctx: OpContext): Promise<Fail | null> {
  if (BROWSER_ONLY.has(op.op) && ctx.actor === 'agent') return fail('only the browser may do this', 'forbidden')
  if (AGENT_ONLY.has(op.op) && ctx.actor === 'browser') return fail('only the agent may do this', 'forbidden')
  const { board } = c
  const card = (id: string) => c.cards.find((x) => x.id === id)
  const touch = (x: Card) => void (x.updated = ctx.now)
  const hasLane = (id: string) => ctx.chapterLaneIds.has(id) || board.lanes.some((l) => l.id === id)
  const onBoard = (node: string) => {
    if (node.startsWith('exp:')) return ctx.experimentIds.has(node.slice(4)) && !board.hidden.includes(node.slice(4))
    if (node.startsWith('card:')) return card(node.slice(5)) !== undefined
    if (node.startsWith('sticky:')) return board.stickies.some((s) => s.id === node.slice(7))
    return false
  }
  const dropNode = (node: string) => {
    delete board.layout[node]
    board.edges = board.edges.filter((e) => e.source !== node && e.target !== node)
  }
  const needCard = (id: string): Card | Fail => card(id) ?? fail(`card ${q(id)} does not exist`)
  const planned = (id: string): PlannedCard | Fail => {
    const found = card(id)
    if (!found) return fail(`card ${q(id)} does not exist`)
    return isRecordedCard(found) ? fail('recorded evidence cannot be edited or launched', 'conflict') : found
  }
  const isFail = (v: Card | Fail): v is Fail => 'code' in v

  switch (op.op) {
    case 'move':
      if (!onBoard(op.node)) return fail('node is not on the board')
      board.layout[op.node] = { x: Math.round(op.x), y: Math.round(op.y) }
      return null
    case 'show-experiment':
      if (!ctx.experimentIds.has(op.experimentId)) return fail('not a chapter experiment')
      board.hidden = board.hidden.filter((h) => h !== op.experimentId)
      return null
    case 'hide-experiment':
      if (!ctx.experimentIds.has(op.experimentId)) return fail('not a chapter experiment')
      if (!board.hidden.includes(op.experimentId)) board.hidden.push(op.experimentId)
      dropNode(nodeId.experiment(op.experimentId))
      return null
    case 'add-sticky':
      if (!isId(op.id)) return fail('sticky id is not valid')
      if (board.stickies.some((s) => s.id === op.id)) return fail(`sticky ${q(op.id)} already exists`)
      board.stickies.push({ id: op.id, text: op.text, tint: op.tint })
      return null
    case 'edit-sticky': {
      const s = board.stickies.find((x) => x.id === op.id)
      if (!s) return fail(`sticky ${q(op.id)} does not exist`)
      if (op.text !== undefined) s.text = op.text
      if (op.tint !== undefined) s.tint = op.tint
      return null
    }
    case 'delete-sticky':
      if (!board.stickies.some((s) => s.id === op.id)) return fail(`sticky ${q(op.id)} does not exist`)
      board.stickies = board.stickies.filter((s) => s.id !== op.id)
      dropNode(nodeId.sticky(op.id))
      return null
    case 'add-edge':
      if (board.edges.some((e) => e.id === op.edge.id)) return fail('edge id already exists')
      if (!onBoard(op.edge.source) || !onBoard(op.edge.target)) return fail('edge ends must be nodes on the board')
      board.edges.push({ ...op.edge })
      return null
    case 'label-edge':
    case 'delete-edge': {
      const e = board.edges.find((x) => x.id === op.id)
      if (!e) return fail('edge does not exist')
      if (op.op === 'label-edge') e.label = op.label
      else board.edges = board.edges.filter((x) => x !== e)
      return null
    }
    case 'add-lane':
      if (!isId(op.lane.id)) return fail('lane id is not valid')
      if (hasLane(op.lane.id)) return fail(`lane ${q(op.lane.id)} already exists`)
      board.lanes.push({ id: op.lane.id, label: op.lane.label, summary: op.lane.summary })
      return null
    case 'reset-board':
      board.hidden = []
      board.layout = {}
      board.stickies = []
      board.edges = []
      return null
    case 'record-external': {
      const n = op.card
      if (ctx.experimentIds.has(n.id)) return fail('id belongs to a chapter experiment', 'conflict')
      const existing = card(n.id)
      if (existing && !isRecordedCard(existing)) return fail('id belongs to a planned card', 'conflict')
      const candidate: RecordedCard = { question: '', dataset: '', model: '', ...clone(n), kind: 'recorded',
        created: existing?.created ?? ctx.now, updated: existing?.updated ?? ctx.now, log: existing?.log ?? [] }
      const errors = cardErrors(candidate, 'recorded card')
      if (errors.length) return fail(errors.join('; '))
      if (existing) {
        if (canonicalJson(existing) !== canonicalJson(candidate)) return fail('recorded evidence differs', 'conflict')
      } else {
        if (!hasLane(n.lane)) return fail('lane does not exist')
        c.cards.push(candidate)
      }
      const target = nodeId.card(n.id)
      for (const source of new Set(op.after ?? [])) {
        if (!onBoard(source)) return fail('edge ends must be nodes on the board')
        const edge = { id: `xy-edge__${source}-${target}`, source, target, sourceHandle: null, targetHandle: null, label: '' }
        const edgeErr = edgeErrors(edge, 'record-external edge')
        if (edgeErr.length) return fail(edgeErr.join('; '))
        const prior = board.edges.find((e) => e.id === edge.id)
        if (!prior) board.edges.push(edge)
        else if (canonicalJson(prior) !== canonicalJson(edge)) return fail('edge id already exists')
      }
      return null
    }
    case 'add-card': {
      const n = op.card
      if (!isId(n.id)) return fail('card id is not valid')
      if (card(n.id)) return fail(`card ${q(n.id)} already exists`)
      if (!hasLane(n.lane)) return fail('lane does not exist')
      if (n.title.length < 1 || n.title.length > 120) return fail('title must be 1 to 120 characters')
      c.cards.push({
        id: n.id,
        title: n.title,
        lane: n.lane,
        status: 'idea',
        question: n.question ?? '',
        dataset: n.dataset ?? '',
        model: n.model ?? '',
        spec: null,
        approval: null,
        runs: [],
        log: [],
        created: ctx.now,
        updated: ctx.now,
      })
      return null
    }
    case 'edit-card': {
      const x = planned(op.id)
      if (isFail(x)) return x
      const f = op.fields
      if (f.lane !== undefined && !hasLane(f.lane)) return fail('lane does not exist')
      if (f.title !== undefined && (f.title.length < 1 || f.title.length > 120)) return fail('title must be 1 to 120 characters')
      for (const k of CARD_FIELD_KEYS) if (f[k] !== undefined) x[k] = f[k]
      touch(x)
      return null
    }
    case 'set-spec': {
      const x = planned(op.id)
      if (isFail(x)) return x
      if (x.status === 'running') return fail('a running card cannot change its spec', 'conflict')
      if (x.approval) x.log.push({ at: ctx.now, by: 'agent', text: `New spec: the approval of ${x.approval.spec_hash.slice(0, 12)} no longer applies.` })
      x.spec = clone(op.spec)
      x.approval = null
      x.status = 'proposed'
      touch(x)
      return null
    }
    case 'approve': {
      const x = planned(op.id)
      if (isFail(x)) return x
      if (x.status !== 'proposed' || !x.spec) return fail('the card is not waiting for approval', 'conflict')
      const hash = await specHash(x.spec)
      if (op.spec_hash !== hash) return fail('the spec changed after you looked at it', 'conflict')
      x.approval = { at: ctx.now, by: 'author', via: 'board-button', spec_hash: hash }
      x.log.push({ at: ctx.now, by: 'author', text: `Approved the spec ${hash.slice(0, 12)}.` })
      x.status = 'approved'
      touch(x)
      return null
    }
    case 'revoke': {
      const x = planned(op.id)
      if (isFail(x)) return x
      if (x.status !== 'approved') return fail('the card is not approved', 'conflict')
      x.approval = null
      x.log.push({ at: ctx.now, by: 'author', text: 'Withdrew the approval.' })
      x.status = 'proposed'
      touch(x)
      return null
    }
    case 'set-status': {
      const x = planned(op.id)
      if (isFail(x)) return x
      if (['open', 'pass', 'fail', 'void'].includes(op.status)) {
        if (!x.runs.some((r) => r.finished !== null)) return fail('this status needs at least one finished run')
        if (x.runs.some((r) => r.finished === null)) return fail('this status needs every run to be finished')
      }
      x.status = op.status
      touch(x)
      return null
    }
    case 'link-run': {
      const x = planned(op.id)
      if (isFail(x)) return x
      if (!x.approval || !x.spec) return fail('the card has no approved spec', 'conflict')
      const hash = await specHash(x.spec)
      if (hash !== x.approval.spec_hash || op.run.spec_hash !== hash) return fail('the run does not match the approved spec', 'conflict')
      const run: Run = clone(op.run)
      const at = x.runs.findIndex((r) => r.app_id === run.app_id)
      const open = x.status === 'running' || x.status === 'open'
      if (at >= 0 ? !open : !open && x.status !== 'approved') return fail(`a card that is ${x.status} takes no run; it needs a new spec and a new approval`, 'conflict')
      if (at >= 0) x.runs[at] = run
      else x.runs.push(run)
      if (x.runs.some((r) => r.finished === null)) x.status = 'running'
      else if (x.status === 'running' || x.status === 'approved') x.status = 'open'
      touch(x)
      return null
    }
    case 'log': {
      const x = needCard(op.id)
      if (isFail(x)) return x
      if (op.text.length < 1 || op.text.length > STRING_LIMIT) return fail(`text must be 1 to ${STRING_LIMIT} characters`)
      x.log.push({ at: ctx.now, by: ctx.actor === 'agent' ? 'agent' : 'author', text: op.text })
      touch(x)
      return null
    }
  }
}

export async function applyOps(canvas: Canvas, ops: Op[], ctx: OpContext): Promise<OpResult> {
  const next = clone(canvas)
  const failures: Array<Fail & { at: string }> = []
  for (const [i, op] of ops.entries()) {
    const f = await applyOne(next, op, ctx)
    if (f) failures.push({ ...f, at: `ops[${i}] ${op.op}` })
  }
  if (failures.length) {
    const code = (['forbidden', 'invalid', 'conflict'] as const).find((c) => failures.some((f) => f.code === c)) ?? 'invalid'
    return { ok: false, code, errors: failures.map((f) => `${f.at}: ${f.message}`) }
  }
  const errors = schemaErrors(next)
  if (errors.length === 0) errors.push(...(await integrityErrors(next)))
  if (errors.length === 0) errors.push(...privacyErrors(next))
  if (errors.length) return { ok: false, code: 'invalid', errors }
  return { ok: true, canvas: next }
}
