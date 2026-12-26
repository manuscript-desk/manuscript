import type { Era, EraNote, Figure, Status } from '../domain/experiments.ts'
import type { ParsedChapter, ParsedExperiment } from './types.ts'
import { uniqueId } from '../canvas/ids.ts'

export const CHAPTER_PATH = 'thesis/plans/chapter-1.tex'
type Registry = readonly (readonly [string, RegExp])[]

const STATUS_RULES: Registry = [
  ['open', /^no pass recorded/],
  ['void', /^(void|do not cite|not read)/],
  ['killed', /^killed/],
  ['fail', /^(fail|no pass|not passed|no gain|negative|decisive negative|refuted)/],
  ['not-run', /^not run/],
  ['pass', /^pass(?!.*\bfail)/],
]

const MONTHS = 'january february march april may june july august september october november december'.split(' ')
const FLOAT_TAGS = [
  ['\\begin{figure}', '\\end{figure}'],
  ['\\begin{table}', '\\end{table}'],
] as const
const FIGURE_EXT = /\.(?:png|jpg|jpeg|gif|svg|pdf)$/i
const replacements = [
  ['\\allowbreak{}', ''], ['{-}', '-'], ['\\pm', '±'], ['\\times', '×'], ['\\geq', '≥'], ['\\leq', '≤'],
  ['\\approx', '≈'], ['\\sim', '~'], ['\\%', '%'], ['\\$', '$'], ['\\&', '&'], ['\\_', '_'], ['\\#', '#'],
  ['\\S', '§'], ['``', '“'], ["''", '”'], ['---', '—'], ['--', '–'], ['~', ' '], ['\\,', ' '], ['\\ ', ' '],
] as const

function safeFigureSrc(raw: string): string | null {
  const src = raw.trim()
  if (!src || /[\s\0\\?#%:]/.test(src)) return null
  const segments = src.split('/')
  const start = segments[0] === '.' && segments.length > 1 ? 1 : 0
  for (let i = start; i < segments.length; i++) {
    const seg = segments[i]
    if (!seg || seg === '.' || seg === '..') return null
  }
  return FIGURE_EXT.test(segments[segments.length - 1]) ? src : null
}

function findFloatEnvs(tex: string): Array<{ start: number; end: number; body: string }> {
  const nextBegin = FLOAT_TAGS.map(([open]) => tex.indexOf(open, 0))
  const out: Array<{ start: number; end: number; body: string }> = []
  let pos = 0
  for (;;) {
    let bestStart = -1
    let bestKind = -1
    for (let k = 0; k < FLOAT_TAGS.length; k++) {
      if (nextBegin[k] === -1) continue
      if (nextBegin[k] < pos) nextBegin[k] = tex.indexOf(FLOAT_TAGS[k][0], pos)
      const idx = nextBegin[k]
      if (idx !== -1 && (bestStart === -1 || idx < bestStart)) {
        bestStart = idx
        bestKind = k
      }
    }
    if (bestStart === -1) break
    const [open, close] = FLOAT_TAGS[bestKind]
    const bodyStart = bestStart + open.length
    const closeIdx = tex.indexOf(close, bodyStart)
    if (closeIdx === -1) {
      nextBegin[bestKind] = -1
      continue
    }
    const end = closeIdx + close.length
    out.push({ start: bestStart, end, body: tex.slice(bodyStart, closeIdx) })
    pos = end
  }
  return out
}

function stripFloatEnvs(tex: string): string {
  const envs = findFloatEnvs(tex)
  if (!envs.length) return tex
  let out = ''
  let pos = 0
  for (const env of envs) {
    out += tex.slice(pos, env.start)
    pos = env.end
  }
  return out + tex.slice(pos)
}

function extractCaption(body: string): string {
  const marker = '\\caption'
  let pos = 0
  for (;;) {
    const start = body.indexOf(marker, pos)
    if (start === -1) return ''
    let i = start + marker.length
    while (i < body.length && /\s/.test(body[i])) i++
    if (body[i] === '[') {
      let brackets = 1
      i++
      while (i < body.length && brackets > 0) {
        if (body[i] === '\\' && i + 1 < body.length) i += 2
        else {
          if (body[i] === '[') brackets++
          else if (body[i] === ']') brackets--
          i++
        }
      }
      while (i < body.length && /\s/.test(body[i])) i++
    }
    if (body[i] !== '{') {
      pos = i
      continue
    }
    const contentStart = i + 1
    let depth = 1
    i = contentStart
    while (i < body.length && depth > 0) {
      if (body[i] === '\\' && i + 1 < body.length) i += 2
      else {
        if (body[i] === '{') depth++
        else if (body[i] === '}') depth--
        i++
      }
    }
    return depth === 0 ? body.slice(contentStart, i - 1) : ''
  }
}

function clean(text: string, refs: Map<string, string>) {
  let s = stripFloatEnvs(text)
    .replace(/(Figure|Table|Equation)s?~\\(?:eq)?ref\{([^}]+)\}/g, (_, kind, id) => refs.get(id) ?? `the ${kind}`)
    .replace(/\\(?:eq)?ref\{[^}]+\}|\\cite\w*\{[^}]+\}/g, '').replace(/\$([^$]*)\$/g, '$1')
  for (const [a, b] of replacements) s = s.split(a).join(b)
  return s.replace(/\\[a-zA-Z]+\*?(?:\[[^\]]*\])?|[{}]/g, '').replace(/\s+/g, ' ').trim()
}

export function figureIndex(sources: Iterable<string>): Map<string, Figure> {
  const figures = new Map<string, Figure>()
  for (const tex of sources) for (const { body } of findFloatEnvs(tex)) {
    const rawSrc = body.match(/\\includegraphics(?:\[[^\]]*\])?\{([^}]+)\}/)?.[1]
    const label = body.match(/\\label\{([^}]+)\}/)?.[1]
    const src = rawSrc ? safeFigureSrc(rawSrc) : null
    if (src && label) {
      const caption = clean(extractCaption(body).replace(/\\label\s*\{[^}]*\}/g, ''), new Map())
      figures.set(label, { src, caption })
    }
  }
  return figures
}

function eraRange(span: string): [string, string] {
  const words = span.toLowerCase().match(/[a-z]+|\d{4}/g) ?? []
  const years = words.filter((s) => /^\d/.test(s))
  if (!years.length) return ['', '']
  const months = words.flatMap((s) => MONTHS.includes(s) ? [String(MONTHS.indexOf(s) + 1).padStart(2, '0')] : [])
  return [years[0] + '-' + (months[0] ?? '01'), years.at(-1) + '-' + (months.at(-1) ?? '12')]
}

function stripComment(line: string): string {
  return line.replace(/((?:^|[^\\])(?:\\\\)*)%.*$/, '$1')
}

function headingMatch(line: string): ['subsection' | 'subsubsection', string] | undefined {
  const m = line.match(/^\\(subsection|subsubsection)\{/)
  if (!m) return
  let depth = 1
  for (let i = m[0].length; i < line.length; i++) {
    if (line[i] === '{') depth++
    else if (line[i] === '}' && --depth === 0) return [m[1] as 'subsection' | 'subsubsection', line.slice(m[0].length, i)]
  }
}

function bold(body: string): [string, string] | undefined {
  if (!body.startsWith('\\textbf{')) return
  let depth = 1
  for (let i = 8; i < body.length; i++) {
    if (body[i] === '{') depth++
    if (body[i] === '}' && --depth === 0) return [body.slice(8, i), body.slice(i + 1)]
  }
}

function slug(text: string) {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '') || 'untitled'
}

const tags = (registry: Registry, text: string) => registry.filter(([, re]) => re.test(text)).map(([name]) => name)

function splitFieldList(raw: string): string[] {
  const cleaned = raw.replace(/\.+$/, '').trim()
  if (!cleaned) return []
  return [...new Set(
    cleaned
      .split(/\s*(?:,|;|\band\b)\s*/i)
      .map((part) => part.replace(/\.+$/, '').trim())
      .filter(Boolean),
  )]
}

export function hasExperimentMapSection(tex: string): boolean {
  return tex.split(/\r?\n/).some((line) => stripComment(line).startsWith('\\section{Experiment Map}'))
}

export function parseChapter(tex: string, figures = figureIndex([tex]), source = CHAPTER_PATH): ParsedChapter {
  const refs = new Map<string, string>()
  for (const [label, fig] of figures) {
    const tag = fig.caption.match(/\b((?:TR|Supp) (?:Figure|Table) \d+)/)?.[1]
    if (tag) refs.set(label, tag)
  }
  const plain = (s: string) => clean(s, refs)
  const eras: Era[] = []
  const experiments: ParsedExperiment[] = []
  const lines = tex.split(/\r?\n/)
  const ids = new Set<string>()
  const eraIds = new Set<string>()
  let era: Era | undefined
  let group: string | null = null
  let note: EraNote | undefined
  let entry: Pick<ParsedExperiment, 'id' | 'title' | 'era' | 'group' | 'when' | 'start' | 'end' | 'dateFromEra' | 'line'> | undefined
  let raw: string[] = []
  let fields = new Map<string, string>()
  let field: string | undefined
  let depth = 0

  function finish() {
    if (!entry) return
    const value = (name: string) => plain(fields.get(name) ?? '')
    const text = raw.join(' ')
    const verdict = value('Verdict')
    const gaps = raw.flatMap((line, i) => {
      if (!line.includes('\\textbf{To do:}')) return []
      let gap = plain(line)
      if (gap.endsWith('To do:') && raw[i + 1]) gap += ' ' + plain(raw[i + 1])
      return gap.trim() && gap.trim() !== 'To do:' ? [gap] : []
    })
    const listField = (...names: string[]) => [
      ...new Set(names.flatMap((name) => splitFieldList(value(name)))),
    ]
    const labels = new Set([...text.matchAll(/\\ref\{(fig:[^}]+)\}/g)].map((m) => m[1]))
    experiments.push({ ...entry, question: value('Question'), setup: value('Setup'), result: value('Result'), verdict,
      status: (tags(STATUS_RULES, verdict.toLowerCase())[0] ?? 'open') as Status,
      doNotCite: verdict.toLowerCase().includes('do not cite'), rerun: value('Rerun notes'),
      people: listField('Owner', 'Owners', 'People'),
      datasets: listField('Dataset', 'Datasets'),
      models: listField('Model', 'Models'),
      gaps: [...new Set(gaps)], figures: [...labels].flatMap((l) => figures.get(l) ?? []),
    })
    entry = undefined
  }

  const start = lines.findIndex((l) => stripComment(l).startsWith('\\section{Experiment Map}'))
  for (let n = start < 0 ? lines.length : start + 1; n < lines.length; n++) {
    const line = lines[n]
    const code = stripComment(line)
    if (code.startsWith('\\section{')) break
    const heading = headingMatch(code)
    if (heading) {
      finish()
      depth = 0
      if (heading[0] === 'subsection') {
        const [span, ...parts] = heading[1].split(': ')
        const [start, end] = eraRange(span)
        const id = uniqueId(slug(heading[1]), eraIds)
        eraIds.add(id)
        era = { id, title: parts.join(': ') || span, span, start, end, notes: [] }
        eras.push(era)
        group = null
      } else group = heading[1]
      continue
    }
    if (code.includes('\\begin{itemize}')) depth++
    if (code.includes('\\end{itemize}')) {
      depth = Math.max(0, depth - 1)
      if (depth === 0) finish()
      continue
    }
    const item = code.match(/^\s*\\item (.*)/)
    if (item && depth === 1 && era) {
      finish()
      const label = bold(item[1])
      if (label && label[0].endsWith(':')) {
        note = { kind: plain(label[0].slice(0, -1)), text: plain(label[1]), line: n + 1 }
        era.notes.push(note)
        continue
      }
      note = undefined
      const title = plain(label?.[0] ?? item[1])
      const paren = label?.[1] ?? ''
      const dates = [...paren.matchAll(/\b\d{4}(?:(?:\{-\}|-)(?:0[1-9]|1[0-2])(?:(?:\{-\}|-)(?:0[1-9]|[12]\d|3[01]))?)?\b/g)].map(([d]) => d.replaceAll('{-}', '-'))
      const id = uniqueId(slug(title), ids)
      ids.add(id)
      entry = { id, title, era: era.id, group, when: plain(paren).replace(/^[ ().]+|[ ().]+$/g, '') || era.span,
        start: dates[0] ?? era.start, end: dates.length > 1 && dates.at(-1)! > dates[0] ? dates.at(-1)! : null,
        dateFromEra: !dates.length, line: n + 1 }
      raw = [line]
      fields = new Map()
      field = undefined
    } else if (entry) {
      raw.push(line)
      if (depth !== 2) continue
      const label = item?.[1].match(/^\\textbf\{([^}]*):\}(.*)/)
      if (item) field = label?.[1]
      if (field) fields.set(field, (fields.get(field) ?? '') + ' ' + (label?.[2] ?? line))
    } else if (note && !item && depth === 1) note.text = (note.text + ' ' + plain(line)).trim()
  }
  finish()
  return { source, eras, experiments }
}
