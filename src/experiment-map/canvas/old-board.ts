import { edgeId, slugify, uniqueId } from './ids.ts'
import { TINTS, nodeId, type BoardEdge, type Op, type Tint } from './types.ts'

export const OLD_BOARD_KEY = 'experiment-map/board/v1'

export interface OldBoardContext {
  experimentIds: ReadonlySet<string>
  hidden: readonly string[]
  cardIds: ReadonlySet<string>
  stickyIds: ReadonlySet<string>
  edgeIds: ReadonlySet<string>
}

const MAX_TEXT = 2000
const MAX_LABEL = 200
const MAX_TITLE = 120

const str = (v: unknown) => (typeof v === 'string' ? v : '')
const isTint = (v: unknown): v is Tint => (TINTS as readonly unknown[]).includes(v)
const isPoint = (p: unknown): p is { x: number; y: number } =>
  !!p && Number.isFinite((p as { x: unknown }).x) && Number.isFinite((p as { y: unknown }).y)

const tail = (id: string) => id.slice(id.indexOf(':') + 1)
const safe = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')

export interface OldBoardItem {
  kind: 'node' | 'hide' | 'edge'
  label: string
  add: Op[]
  move: Op[]
  node?: string
  needs?: string[]
}

export function oldBoardToOps(raw: unknown, ctx: OldBoardContext): Op[] | null {
  const items = oldBoardToItems(raw, ctx)
  if (!items) return null
  const of = (kind: OldBoardItem['kind']) => items.filter((i) => i.kind === kind)
  return [...of('node').flatMap((i) => i.add), ...of('hide').flatMap((i) => i.add), ...of('node').flatMap((i) => i.move), ...of('edge').flatMap((i) => i.add)]
}

export function oldBoardToItems(raw: unknown, ctx: OldBoardContext): OldBoardItem[] | null {
  if (!raw || typeof raw !== 'object') return null
  const saved = raw as { nodes?: unknown; edges?: unknown }
  if (!Array.isArray(saved.nodes)) return null

  const stickyIds = new Set(ctx.stickyIds)
  const cardIds = new Set(ctx.cardIds)
  const nodes: OldBoardItem[] = []
  const shown = new Set<string>()
  const mapped = new Map<string, string>()
  const hidden = new Set(ctx.hidden)

  for (const n of saved.nodes as unknown[]) {
    if (!n || typeof n !== 'object') continue
    const { id, type, position, data } = n as { id?: unknown; type?: unknown; position?: unknown; data?: unknown }
    if (typeof id !== 'string' || !isPoint(position)) continue
    const d = (data ?? {}) as Record<string, unknown>
    if (type === 'experiment') {
      const experimentId = str(d.experimentId)
      if (!ctx.experimentIds.has(experimentId)) continue
      shown.add(experimentId)
      const node = nodeId.experiment(experimentId)
      mapped.set(id, node)
      nodes.push({
        kind: 'node',
        label: `experiment ${experimentId}`,
        add: hidden.has(experimentId) ? [{ op: 'show-experiment', experimentId }] : [],
        move: [{ op: 'move', node, x: position.x, y: position.y }],
        node,
      })
    } else if (type === 'note') {
      const stickyId = uniqueId(`n-${safe(tail(id)) || 'note'}`.slice(0, 63).replace(/-+$/, ''), stickyIds)
      stickyIds.add(stickyId)
      const node = nodeId.sticky(stickyId)
      mapped.set(id, node)
      nodes.push({
        kind: 'node',
        label: 'note',
        add: [{ op: 'add-sticky', id: stickyId, text: str(d.text).slice(0, MAX_TEXT), tint: isTint(d.tint) ? d.tint : 'yellow' }],
        move: [{ op: 'move', node, x: position.x, y: position.y }],
        node,
      })
    } else if (type === 'planned') {
      const title = str(d.title).trim().slice(0, MAX_TITLE)
      if (!title) continue
      const cardId = uniqueId(slugify(title), cardIds)
      cardIds.add(cardId)
      const node = nodeId.card(cardId)
      mapped.set(id, node)
      nodes.push({
        kind: 'node',
        label: `planned experiment ${title}`,
        add: [
          {
            op: 'add-card',
            card: {
              id: cardId,
              title,
              lane: 'other',
              question: str(d.question).slice(0, MAX_TEXT),
              dataset: str(d.dataset).slice(0, MAX_TEXT),
              model: str(d.model).slice(0, MAX_TEXT),
            },
          },
        ],
        move: [{ op: 'move', node, x: position.x, y: position.y }],
        node,
      })
    }
  }

  const hides: OldBoardItem[] = [...ctx.experimentIds]
    .filter((id) => !shown.has(id) && !hidden.has(id))
    .map((experimentId) => ({ kind: 'hide', label: `hiding experiment ${experimentId}`, add: [{ op: 'hide-experiment', experimentId }], move: [] }))

  const edgeIds = new Set(ctx.edgeIds)
  const edges: OldBoardItem[] = []
  for (const e of Array.isArray(saved.edges) ? (saved.edges as unknown[]) : []) {
    if (!e || typeof e !== 'object') continue
    const { source, target, sourceHandle, targetHandle, label } = e as Record<string, unknown>
    const s = typeof source === 'string' ? mapped.get(source) : undefined
    const t = typeof target === 'string' ? mapped.get(target) : undefined
    if (!s || !t) continue
    const sh = typeof sourceHandle === 'string' ? sourceHandle : null
    const th = typeof targetHandle === 'string' ? targetHandle : null
    const id = edgeId(s, sh, t, th)
    if (edgeIds.has(id)) continue
    edgeIds.add(id)
    const edge: BoardEdge = { id, source: s, target: t, sourceHandle: sh, targetHandle: th, label: str(label).slice(0, MAX_LABEL) }
    edges.push({ kind: 'edge', label: 'line', add: [{ op: 'add-edge', edge }], move: [], needs: [s, t] })
  }

  return [...nodes, ...hides, ...edges]
}
