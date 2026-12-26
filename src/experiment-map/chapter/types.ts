import type { Era, Experiment, Figure, Status } from '../domain/experiments.ts'
import type { Lane, OpContext } from '../canvas/types.ts'

export interface ParsedExperiment {
  id: string
  title: string
  era: string
  group: string | null
  when: string
  start: string
  end: string | null
  dateFromEra: boolean
  line: number
  question: string
  setup: string
  result: string
  verdict: string
  status: Status
  doNotCite: boolean
  rerun: string
  people: string[]
  datasets: string[]
  models: string[]
  gaps: string[]
  figures: Figure[]
}

export interface ParsedChapter {
  source: string
  eras: Era[]
  experiments: ParsedExperiment[]
}

export interface ChapterSnapshot extends Omit<ParsedChapter, 'experiments'> {
  experiments: Experiment[]
  lanes: Lane[]
  people: string[]
  datasets: string[]
  models: string[]
  rev: string
}

export type ChapterIndex = Pick<OpContext, 'experimentIds' | 'chapterLaneIds'>
