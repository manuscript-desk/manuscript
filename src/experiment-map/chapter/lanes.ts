import type { ChapterSnapshot, ParsedChapter, ParsedExperiment } from './types.ts'
import type { Lane } from '../canvas/types.ts'
import type { Missing } from '../domain/experiments.ts'
import { slugify, uniqueId } from '../canvas/ids.ts'

export const LANES: readonly Lane[] = []
export type LaneId = string
export const LANE_INDEX: Record<string, number> = {}

export const OTHER_LANE = { id: 'other', label: 'Other', summary: 'Experiments that match no line of work yet.' }

function missingOf(x: ParsedExperiment): Missing[] {
  const out: Missing[] = []
  if (x.people.length === 0) out.push('owner')
  if (x.datasets.length === 0) out.push('dataset')
  if (x.models.length === 0) out.push('model')
  if (x.dateFromEra) out.push('date')
  if (x.figures.length === 0) out.push('figure')
  return out
}

function cleanLaneLabel(raw: string): string {
  return raw.replace(/\\[a-zA-Z]+\*?(?:\[[^\]]*\])?|[{}]/g, '').replace(/\s+/g, ' ').trim() || 'Experiments'
}

export function chapterLanes(parsed: ParsedChapter): Omit<ChapterSnapshot, 'rev'> {
  const eras = new Map(parsed.eras.map((e) => [e.id, e]))
  const lanes: Lane[] = []
  const reserved = new Set<string>([OTHER_LANE.id])
  const dynamic = new Map<string, string>()
  const experiments = parsed.experiments.map((x) => {
    const era = eras.get(x.era)
    const label = cleanLaneLabel(x.group || era?.title || 'Experiments')
    let lane = dynamic.get(label)
    if (!lane) {
      lane = uniqueId(slugify(label), reserved)
      reserved.add(lane)
      dynamic.set(label, lane)
      lanes.push({ id: lane, label, summary: '' })
    }
    const month = /^\d{4}-(?:0[1-9]|1[0-2])/.test(x.start) ? x.start.slice(0, 7) : (era?.start || '')
    return { ...x, lane, month, missing: missingOf(x) }
  }).sort((a, b) => a.start.localeCompare(b.start) || a.line - b.line)
  const values = (field: 'datasets' | 'people' | 'models') => [...new Set(experiments.flatMap((x) => x[field]))]
  return { ...parsed, experiments, lanes, people: values('people'), datasets: values('datasets').sort(), models: values('models').sort() }
}
