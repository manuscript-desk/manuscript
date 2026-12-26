export interface TimelineItem {
  key: string
  lane: string
  month: string | null
}

export interface TimelineLane {
  id: string
}

export interface LayoutOptions {
  itemWidth: number
  itemHeight: number
  gap: number
  rowsPerLane: number
  minMonthWidth: number
  breakWidth: number
  collapseEmptyRunOf: number
  lanePadding: number
  headerHeight?: number
}

export type Column =
  | { kind: 'month'; month: string; x: number; width: number }
  | { kind: 'next'; x: number; width: number }
  | { kind: 'break'; from: string; to: string; months: number; x: number; width: number }

export interface Track {
  index: number
  y: number
  height: number
}

export interface Segment {
  id: string
  track: number
  x: number
  width: number
  y: number
  height: number
  rows: number
  count: number
  first: string | null
  last: string | null
}

export interface Placement {
  x: number
  y: number
}

export interface TimelineLayout {
  columns: Column[]
  tracks: Track[]
  segments: Segment[]
  placements: Map<string, Placement>
  width: number
  height: number
}

export function addMonths(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number)
  const t = y * 12 + (m - 1) + n
  return `${String(Math.floor(t / 12)).padStart(4, '0')}-${String((t % 12) + 1).padStart(2, '0')}`
}

export function monthRange(from: string, to: string): string[] {
  const out: string[] = []
  for (let m = from; m <= to; m = addMonths(m, 1)) out.push(m)
  return out
}

const NEXT = 'next'

const monthsOf = (items: TimelineItem[]) => items.flatMap((e) => (e.month ? [e.month] : [])).sort()

export function layoutTimeline(
  xs: TimelineItem[],
  o: LayoutOptions,
  lanes: readonly TimelineLane[],
  throughMonth?: string,
): TimelineLayout {
  const cells = new Map<string, TimelineItem[]>()
  for (const x of xs) {
    const key = `${x.lane}|${x.month ?? NEXT}`
    cells.set(key, [...(cells.get(key) ?? []), x])
  }

  const rowsFor = (n: number) => Math.min(o.rowsPerLane, n)
  const colsFor = (n: number) => Math.ceil(n / rowsFor(n))

  const dated = xs.flatMap((x) => (x.month ? [x.month] : []))
  const months = throughMonth ? [...dated, throughMonth] : dated
  months.sort()
  const hasNext = xs.some((e) => e.month === null)
  const columns: Column[] = []
  let x = 0
  if (months.length) {
    const all = monthRange(months[0], months[months.length - 1])
    for (let i = 0; i < all.length; ) {
      const month = all[i]
      const width = Math.max(
        o.minMonthWidth,
        ...lanes.map((l) => {
          const n = cells.get(`${l.id}|${month}`)?.length ?? 0
          return n ? colsFor(n) * (o.itemWidth + o.gap) + o.gap : 0
        }),
      )
      const isBusy = (m: string) => m === throughMonth || xs.some((e) => e.month === m)
      if (!isBusy(month)) {
        let j = i
        while (j < all.length && !isBusy(all[j])) j++
        const run = j - i
        if (run >= o.collapseEmptyRunOf) {
          columns.push({ kind: 'break', from: all[i], to: all[j - 1], months: run, x, width: o.breakWidth })
          x += o.breakWidth
          i = j
          continue
        }
      }
      columns.push({ kind: 'month', month, x, width })
      x += width
      i++
    }
  }
  if (hasNext) {
    const width = Math.max(
      o.minMonthWidth,
      ...lanes.map((l) => {
        const n = cells.get(`${l.id}|${NEXT}`)?.length ?? 0
        return n ? colsFor(n) * (o.itemWidth + o.gap) + o.gap : 0
      }),
    )
    columns.push({ kind: 'next', x, width })
    x += width
  }

  const monthIndex = new Map<string, number>()
  columns.forEach((c, i) => {
    if (c.kind === 'month') monthIndex.set(c.month, i)
    else if (c.kind === 'next') monthIndex.set(NEXT, i)
  })
  const headerHeight = o.headerHeight ?? 28

  interface Draft {
    id: string
    mine: TimelineItem[]
    rows: number
    from: number
    to: number
    track: number
  }
  const drafts: Draft[] = []
  const trackEnds: number[] = []
  for (const lane of lanes) {
    const mine = xs.filter((e) => e.lane === lane.id)
    if (!mine.length) continue
    const idx = mine.map((e) => monthIndex.get(e.month ?? NEXT)!)
    const from = Math.min(...idx)
    const to = Math.max(...idx)
    const rows = Math.max(1, ...mine.map((e) => rowsFor(cells.get(`${lane.id}|${e.month ?? NEXT}`)!.length)))
    let track = trackEnds.findIndex((end) => end < from)
    if (track === -1) track = trackEnds.length
    trackEnds[track] = to
    drafts.push({ id: lane.id, mine, rows, from, to, track })
  }

  const rowsHeight = (rows: number) => headerHeight + rows * (o.itemHeight + o.gap) + o.gap + 2 * o.lanePadding
  const tracks: Track[] = []
  let y = 0
  trackEnds.forEach((_, index) => {
    const height = Math.max(...drafts.filter((d) => d.track === index).map((d) => rowsHeight(d.rows)))
    tracks.push({ index, y, height })
    y += height
  })

  const segments: Segment[] = []
  const placements = new Map<string, Placement>()
  for (const d of drafts) {
    const t = tracks[d.track]
    const a = columns[d.from]
    const b = columns[d.to]
    segments.push({
      id: d.id,
      track: d.track,
      x: a.x,
      width: b.x + b.width - a.x,
      y: t.y,
      height: rowsHeight(d.rows),
      rows: d.rows,
      count: d.mine.length,
      first: monthsOf(d.mine)[0] ?? null,
      last: monthsOf(d.mine).at(-1) ?? null,
    })
    for (const [key, items] of cells) {
      if (!key.startsWith(`${d.id}|`)) continue
      const cx = columns[monthIndex.get(items[0].month ?? NEXT)!].x
      const r = rowsFor(items.length)
      items.forEach((item, i) => {
        placements.set(item.key, {
          x: cx + o.gap + Math.floor(i / r) * (o.itemWidth + o.gap),
          y: t.y + o.lanePadding + headerHeight + o.gap + (i % r) * (o.itemHeight + o.gap),
        })
      })
    }
  }

  return { columns, tracks, segments, placements, width: x, height: y }
}
