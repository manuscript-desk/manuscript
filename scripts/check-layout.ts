import { repoRoot as activeRoot } from '../src/lib/repo.ts'
import { cardMonth } from '../src/experiment-map/canvas/card-timeline.ts'
import { mergedLanes } from '../src/experiment-map/canvas/lanes.ts'
import type { Board, PlannedCard } from '../src/experiment-map/canvas/types.ts'
import { loadChapter } from '../src/experiment-map/chapter/source.ts'
import { countBy } from '../src/experiment-map/domain/experiments.ts'
import { layoutTimeline, type TimelineItem } from '../src/experiment-map/domain/timeline-layout.ts'

const options = { itemWidth: 196, itemHeight: 44, gap: 6, rowsPerLane: 4, minMonthWidth: 48, breakWidth: 132, collapseEmptyRunOf: 3, lanePadding: 6, headerHeight: 28 }

const board: Board = {
  version: 1,
  lanes: [{ id: 'planning', label: 'Planning', summary: 'Sample board lane.' }],
  hidden: [],
  layout: {},
  stickies: [],
  edges: [],
}
const base: Omit<PlannedCard, 'id' | 'title' | 'lane' | 'status'> = {
  question: '',
  dataset: '',
  model: '',
  spec: null,
  approval: null,
  runs: [],
  log: [],
  created: '2026-11-20T09:00:00.000Z',
  updated: '2026-11-21T09:00:00.000Z',
}
const run = (started: string, finished: string | null) => ({
  sha: 'abc1234',
  app_id: 'app',
  spec_hash: 'h',
  started,
  finished,
  outcome: finished ? ('succeeded' as const) : ('running' as const),
  results_path: 'results/x',
  metrics: {},
  counts: {},
})
const cards: PlannedCard[] = [
  { ...base, id: 'c-idea', title: 'Idea', lane: 'lorax', status: 'idea' },
  { ...base, id: 'c-running', title: 'Running', lane: 'lorax', status: 'running', runs: [run('2026-11-22T08:00:00.000Z', null)] },
  { ...base, id: 'c-pass', title: 'Pass', lane: 'lorax', status: 'pass', runs: [run('2026-09-01T08:00:00.000Z', '2026-09-02T08:00:00.000Z')] },
  { ...base, id: 'b-idea', title: 'Idea', lane: 'planning', status: 'idea' },
  { ...base, id: 'b-running', title: 'Running', lane: 'planning', status: 'running', runs: [run('2026-11-22T08:00:00.000Z', null)] },
  { ...base, id: 'b-pass', title: 'Pass', lane: 'planning', status: 'pass', runs: [run('2026-10-01T08:00:00.000Z', '2026-10-03T08:00:00.000Z')] },
]
const chapter = await loadChapter(activeRoot())
const { experiments } = chapter
const lanes = mergedLanes(chapter, { board, cards })
const items: TimelineItem[] = [
  ...experiments.map((x) => ({ key: `exp:${x.id}`, lane: x.lane, month: x.month || null })),
  ...cards.map((c) => ({ key: `card:${c.id}`, lane: c.lane, month: cardMonth(c) })),
]
const laneOf = new Map(items.map((i) => [i.key, i.lane]))

const L = layoutTimeline(items, options, lanes, '2026-11')
console.log('experiments', experiments.length, countBy(experiments, (x) => x.lane), 'cards', cards.length)
console.log('size', L.width, 'x', L.height)
console.log(L.columns.map((c) => (c.kind === 'month' ? `${c.month}:${c.width}` : c.kind === 'next' ? `NEXT:${c.width}` : `BREAK ${c.from}..${c.to} (${c.months})`)).join('  '))
console.log('tracks', L.tracks.length)
for (const t of L.tracks) console.log(`track ${t.index} y=${t.y} h=${t.height}`)
for (const s of L.segments) console.log(`${s.id} track=${s.track} x=${s.x}..${s.x + s.width} y=${s.y} h=${s.height} rows=${s.rows} n=${s.count} ${s.first}..${s.last}`)

for (const a of L.segments)
  for (const b of L.segments) {
    if (a.id >= b.id || a.track !== b.track) continue
    if (a.x < b.x + b.width && b.x < a.x + a.width) throw new Error(`segments ${a.id} and ${b.id} overlap in track ${a.track}`)
  }

const seen = new Set<string>()
for (const [key, p] of L.placements) {
  const k = `${p.x},${p.y}`
  if (seen.has(k)) throw new Error(`overlap at ${k} (${key})`)
  seen.add(k)
  const s = L.segments.find((g) => g.id === laneOf.get(key))!
  const inside = p.x >= s.x && p.x + options.itemWidth <= s.x + s.width && p.y >= s.y && p.y + options.itemHeight <= s.y + s.height - options.lanePadding
  if (!inside) throw new Error(`chip ${key} outside segment ${s.id}`)
}
if (L.placements.size !== items.length) throw new Error(`placed ${L.placements.size} of ${items.length}`)

const next = L.columns.find((c) => c.kind === 'next')
if (!next) throw new Error('no Next column')
if (L.columns.at(-1) !== next) throw new Error('Next column is not last')
for (const key of ['card:c-idea', 'card:b-idea']) {
  if (L.placements.get(key)!.x < next.x) throw new Error(`${key} is not in the Next column`)
}
for (const key of ['card:c-running', 'card:c-pass', 'card:b-running', 'card:b-pass']) {
  if (L.placements.get(key)!.x >= next.x) throw new Error(`${key} is in the Next column`)
}
if (!L.columns.some((c) => c.kind === 'month' && c.month === '2026-11')) throw new Error('axis does not reach the current month')
console.log('ok: every item placed once, chips inside their segments, no overlap in a track, cards placed by status')
