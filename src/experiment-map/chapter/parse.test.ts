import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { appRoot } from '@/lib/app-root'
import { pdflatex, pdflatexMissing, requirePdflatex, runPdflatex, writeDocument } from '@/lib/thesis/test-pdflatex'
import { ID_PATTERN } from '../canvas/types.ts'
import { chapterLanes } from './lanes.ts'
import { figureIndex, parseChapter } from './parse.ts'
import { loadChapter, MAX_TEX_BYTES } from './source.ts'

const FIXTURE = path.resolve(import.meta.dirname, 'fixtures/chapter-1.tex')

function readBraceGroup(s: string, start: number): [string, number] | null {
  if (s[start] !== '{') return null
  let depth = 1
  let i = start + 1
  while (i < s.length && depth > 0) {
    if (s[i] === '\\' && i + 1 < s.length) i += 2
    else {
      if (s[i] === '{') depth++
      else if (s[i] === '}') depth--
      i++
    }
  }
  return depth === 0 ? [s.slice(start + 1, i - 1), i] : null
}

function parseAuxCaptions(aux: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const line of aux.split(/\r?\n/)) {
    if (!line.startsWith('\\newlabel{')) continue
    const labelGrp = readBraceGroup(line, '\\newlabel'.length)
    if (!labelGrp || labelGrp[0].endsWith('@cref')) continue
    const outerGrp = readBraceGroup(line, labelGrp[1])
    if (!outerGrp) continue
    const inner = outerGrp[0]
    const g1 = readBraceGroup(inner, 0)
    const g2 = g1 && readBraceGroup(inner, g1[1])
    const g3 = g2 && readBraceGroup(inner, g2[1])
    if (g3) out.set(labelGrp[0], g3[0])
  }
  return out
}

function normalizeOracleCaption(s: string): string {
  return s
    .replace(/\\(?:protect|relax)\b/g, '')
    .replace(/\\SI\b/g, '')
    .replace(/§I\s*/g, '')
    .replace(/\\S\b\s*/g, '§')
    .replace(/§\s+/g, '§')
    .replace(/\\([%$&_#])/g, '$1')
    .replace(/\\(?=\d)/g, '$')
    .replace(/\\[a-zA-Z]+\*?(?:\[[^\]]*\])?/g, '')
    .replace(/[{}]/g, '')
    .replace(/``|''|[“”]/g, '"')
    .replace(/---|--|—|–/g, '-')
    .replace(/~/g, ' ')
    .replace(/\s+([.,;:)\]])/g, '$1')
    .replace(/\s+/g, ' ')
    .replace(/\.$/, '')
    .trim()
}

async function readThesisTexFiles(root: string): Promise<string[]> {
  const thesis = path.join(root, 'thesis')
  const texts: string[] = []
  async function visit(dir: string) {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      if (dir === thesis && entry.name.startsWith('build')) continue
      const full = path.join(dir, entry.name)
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) await visit(full)
      else if (entry.isFile() && entry.name.endsWith('.tex')) texts.push(await fs.readFile(full, 'utf8'))
    }
  }
  await visit(thesis)
  return texts
}

it('parses every structured field, era note, lane, figure, table ref and status from the checked-in fixture', async () => {
  const tex = await fs.readFile(FIXTURE, 'utf8')
  const figs = figureIndex([tex])
  const chapter = chapterLanes(parseChapter(tex, figs))

  expect(figs.get('fig:bm-1')).toEqual({
    src: 'benchmarks/bm-fig-01.png',
    caption: 'TR Figure 1: Baseline retention curve on Bench-A.',
  })
  expect(figs.get('fig:bm-2')).toEqual({
    src: 'benchmarks/bm-fig-02.png',
    caption: 'TR Figure 2: End-to-end ageing workflow.',
  })
  expect(figs.get('tab:bm-5')).toEqual({
    src: 'benchmarks/bm-tab-05.png',
    caption: 'TR Table 5: Failure-mode matrix on held-out batches.',
  })

  expect(chapter.eras).toEqual([
    {
      id: 'october-2024-initial-benchmarks',
      title: 'Initial Benchmarks',
      span: 'October 2024',
      start: '2024-10',
      end: '2024-10',
      notes: [
        {
          kind: 'Context',
          text: 'Baseline damp-heat benchmarks with Morgan and Chen.',
          line: 7,
        },
      ],
    },
    {
      id: 'january-to-may-2025-polymer-caps',
      title: 'Polymer Caps',
      span: 'January to May 2025',
      start: '2025-01',
      end: '2025-05',
      notes: [],
    },
    {
      id: 'september-to-november-2026-bilayer-programme',
      title: 'Bilayer Programme',
      span: 'September to November 2026',
      start: '2026-09',
      end: '2026-11',
      notes: [],
    },
    {
      id: 'december-2026-humidity-screening',
      title: 'Humidity Screening',
      span: 'December 2026',
      start: '2026-12',
      end: '2026-12',
      notes: [],
    },
  ])

  expect(chapter.experiments).toHaveLength(6)
  expect(chapter.experiments.map((e) => e.id)).toEqual([
    'alumina-barrier-baseline',
    'edge-ingress-probe',
    'polymer-external-check',
    'polymer-external-check-2',
    'bilayer-a-b-arm',
    'humidity-cohort-audit',
  ])

  expect(chapter.experiments[0]).toMatchObject({
    id: 'alumina-barrier-baseline',
    title: 'Alumina Barrier Baseline',
    era: 'october-2024-initial-benchmarks',
    group: null,
    when: '2024-10-12',
    line: 8,
    lane: 'initial-benchmarks',
    status: 'pass',
    doNotCite: false,
    start: '2024-10-12',
    end: null,
    dateFromEra: false,
    month: '2024-10',
    question: 'Does an atomic-layer alumina barrier suppress halide loss on Bench-A?',
    setup: 'Morgan and Chen evaluated Alumina-ALD and Glass-Seal cells on Bench-A.',
    result: 'TR Figure 1 and TR Figure 2 summarise 1000-hour retention.',
    verdict: 'Pass.',
    rerun: 'Check TR Table 5 before quoting.',
    people: ['Alex Morgan', 'Mei Chen'],
    datasets: ['Bench-A'],
    models: ['Alumina-ALD', 'Glass-Seal'],
    gaps: ['To do: Verify calibration on held-out chambers.'],
    figures: [
      {
        src: 'benchmarks/bm-fig-01.png',
        caption: 'TR Figure 1: Baseline retention curve on Bench-A.',
      },
      {
        src: 'benchmarks/bm-fig-02.png',
        caption: 'TR Figure 2: End-to-end ageing workflow.',
      },
    ],
    missing: [],
  })

  expect(chapter.experiments[1]).toMatchObject({
    id: 'edge-ingress-probe',
    era: 'october-2024-initial-benchmarks',
    lane: 'initial-benchmarks',
    status: 'void',
    doNotCite: true,
    start: '2024-10-15',
    end: '2024-10-20',
    month: '2024-10',
  })

  expect(chapter.experiments[2]).toMatchObject({
    id: 'polymer-external-check',
    era: 'january-to-may-2025-polymer-caps',
    lane: 'polymer-caps',
    status: 'fail',
    start: '2025-01',
    end: null,
    dateFromEra: true,
    month: '2025-01',
    people: ['Mei Chen'],
    datasets: ['Bench-B'],
    models: ['Polymer-Cap'],
  })

  expect(chapter.experiments[3]).toMatchObject({
    id: 'polymer-external-check-2',
    lane: 'polymer-caps',
    status: 'killed',
    start: '2025-03-04',
    month: '2025-03',
  })

  expect(chapter.experiments[4]).toMatchObject({
    id: 'bilayer-a-b-arm',
    title: 'Bilayer A–B Arm',
    group: 'Bilayer Sweep',
    lane: 'bilayer-sweep',
    status: 'not-run',
    start: '2026-10-05',
    month: '2026-10',
    datasets: ['Bench-C'],
    models: ['Bilayer-v1'],
  })

  expect(chapter.experiments[5]).toMatchObject({
    id: 'humidity-cohort-audit',
    lane: 'humidity-screening',
    status: 'open',
    start: '2026-12-02',
    month: '2026-12',
    datasets: ['Chamber-D'],
  })
  expect(chapter.lanes.at(-1)).toMatchObject({ id: 'humidity-screening', label: 'Humidity Screening' })
})

it('smoke-tests parsing the bundled minimal thesis chapter and verifies every labelled thesis float is indexed cleanly', async () => {
  const root = path.join(appRoot(), 'examples/minimal-thesis')
  const chapter = await loadChapter(root)
  const laneIds = new Set(chapter.lanes.map((l) => l.id))
  expect(chapter.rev).toMatch(/^[0-9a-f]{64}$/)
  expect(chapter.eras.length).toBeGreaterThan(0)
  expect(chapter.experiments.length).toBeGreaterThan(0)
  expect(chapter.lanes.length).toBeGreaterThan(0)
  for (const exp of chapter.experiments) {
    expect(exp.id).toMatch(ID_PATTERN)
    expect(exp.title.length).toBeGreaterThan(0)
    expect(laneIds.has(exp.lane)).toBe(true)
  }

  const sources = await readThesisTexFiles(root)
  const indexed = figureIndex(sources)
  const independentLabels = new Set<string>()
  const indexablePath = /^(?:\.\/)?(?:[^/\s\0\\?#%:]+(?:\/[^/\s\0\\?#%:]+)*)\.(?:png|jpg|jpeg|gif|svg|pdf)$/i
  for (const tex of sources) {
    for (const [, , body] of tex.matchAll(/\\begin\{(figure|table)\}([\s\S]*?)\\end\{\1\}/g)) {
      const rawSrc = body.match(/\\includegraphics(?:\[[^\]]*\])?\{([^}]+)\}/)?.[1]?.trim()
      const label = body.match(/\\label\{([^}]+)\}/)?.[1]
      if (!rawSrc || !label || !indexablePath.test(rawSrc)) continue
      const segments = rawSrc.replace(/^\.\//, '').split('/')
      if (segments.some((s) => s === '.' || s === '..')) continue
      independentLabels.add(label)
    }
  }
  expect([...indexed.keys()].sort()).toEqual([...independentLabels].sort())
  for (const [label, fig] of indexed) {
    expect(fig.src).toBe(fig.src.trim())
    expect(fig.caption.startsWith(label)).toBe(false)
  }
})

it.each([
  ['nested braces (two levels)', String.raw`\begin{figure}\includegraphics{a.png}\caption{Outer \emph{inner \textbf{deep}} text.}\label{fig:x}\end{figure}`, 'Outer inner deep text.'],
  ['optional short caption', String.raw`\begin{figure}\includegraphics{a.png}\caption[Short \emph{head} [nested]]{Full caption text.}\label{fig:x}\end{figure}`, 'Full caption text.'],
  ['whitespace after optional short caption', String.raw`\begin{figure}\includegraphics{a.png}\caption[short] {X}\label{fig:x}\end{figure}`, 'X'],
  ['escaped closing bracket in short caption', String.raw`\begin{figure}\includegraphics{a.png}\caption[A \] b]{Full}\label{fig:x}\end{figure}`, 'Full'],
  ['whitespace between caption and opening brace', String.raw`\begin{figure}\includegraphics{a.png}\caption {X}\label{fig:x}\end{figure}`, 'X'],
  ['captionsetup and captionof prefixes before caption', String.raw`\begin{figure}\captionsetup{font=small}\captionof{figure}{Other}\includegraphics{a.png}\caption{Actual caption.}\label{fig:x}\end{figure}`, 'Actual caption.'],
  ['bare caption token before braced caption', String.raw`\begin{figure}\caption\relax\includegraphics{a.png}\caption{Second caption.}\label{fig:x}\end{figure}`, 'Second caption.'],
  ['newline before label', '\\begin{figure}\\includegraphics{a.png}\\caption{Spaced caption.}\n  \\label{fig:x}\\end{figure}', 'Spaced caption.'],
  ['caption after label', String.raw`\begin{figure}\includegraphics{a.png}\label{fig:x}\caption{After label.}\end{figure}`, 'After label.'],
  ['label inside caption stripped cleanly', String.raw`\begin{figure}\includegraphics{a.png}\caption{\label{fig:x} Inside caption.}\end{figure}`, 'Inside caption.'],
  ['spaced label inside caption stripped cleanly', String.raw`\begin{figure}\includegraphics{a.png}\caption{\label {fig:x} Spaced label.}\label{fig:x}\end{figure}`, 'Spaced label.'],
  ['unterminated caption yields empty string', String.raw`\begin{figure}\includegraphics{a.png}\label{fig:x}\caption{Never closed\end{figure}`, ''],
])('extracts captions accurately: %s', (_name, tex, expectedCaption) => {
  expect(figureIndex([tex]).get('fig:x')).toEqual({ src: 'a.png', caption: expectedCaption })
})

it('does not terminate caption early on an escaped closing brace', () => {
  const tex = String.raw`\begin{figure}\includegraphics{a.png}\caption{Left \} right.}\label{fig:x}\end{figure}`
  expect(figureIndex([tex]).get('fig:x')?.caption).toMatch(/^Left .* right\.$/)
})

it('accepts safe trimmed figure paths including uppercase extensions', () => {
  const safe = figureIndex([
    '\\begin{table}\\includegraphics{transfer-report/tr-tab-04.png\n  }\\caption{Wrapped}\\label{tab:wrapped}\\end{table}',
    String.raw`\begin{figure}\includegraphics{./a/c.png}\caption{Dot slash}\label{fig:dot}\end{figure}`,
    String.raw`\begin{figure}\includegraphics{a.b/c.png}\caption{Dotted dir}\label{fig:dir}\end{figure}`,
    String.raw`\begin{figure}\includegraphics{fig/v1.2.png}\caption{Versioned file}\label{fig:ver}\end{figure}`,
    String.raw`\begin{figure}\includegraphics{a/B.PNG}\caption{Uppercase ext}\label{fig:upper}\end{figure}`,
  ])
  expect(Object.fromEntries([...safe].map(([k, v]) => [k, v.src]))).toEqual({
    'tab:wrapped': 'transfer-report/tr-tab-04.png',
    'fig:dot': './a/c.png',
    'fig:dir': 'a.b/c.png',
    'fig:ver': 'fig/v1.2.png',
    'fig:upper': 'a/B.PNG',
  })
})

it.each([
  ['colon', 'C:/x.png'],
  ['backslash', 'a\\b.png'],
  ['internal whitespace', 'a b/c.png'],
  ['query string', 'a?x/b.png'],
  ['fragment hash', 'a#x/b.png'],
  ['percent sign', 'a%20/b.png'],
  ['NUL byte', 'a\0/b.png'],
  ['inner dot segment', 'a/./b.png'],
  ['parent traversal segment', 'a/../b.png'],
  ['leading slash', '/a/b.png'],
  ['double slash', 'a//b.png'],
  ['missing extension', 'a/b'],
  ['disallowed extension', 'a/b.txt'],
])('rejects single-rule unsafe figure path (%s)', (_reason, badSrc) => {
  const tex = `\\begin{figure}\\includegraphics{${badSrc}}\\label{fig:bad}\\end{figure}`
  expect([...figureIndex([tex]).keys()]).toEqual([])
})

it.each([
  [
    'nested float keeps only outer label',
    String.raw`\begin{figure}\includegraphics{out.png}\label{fig:out}\begin{figure}\includegraphics{in.png}\label{fig:in}\end{figure}\end{figure}`,
    ['fig:out'],
  ],
  [
    'crossed figure and table keeps outer figure only',
    String.raw`\begin{figure}\includegraphics{a.png}\label{fig:a}\begin{table}\includegraphics{b.png}\label{tab:b}\end{figure}\end{table}`,
    ['fig:a'],
  ],
  [
    'starred figure* is ignored',
    String.raw`\begin{figure*}\includegraphics{a.png}\label{fig:star}\end{figure*}`,
    [],
  ],
  [
    'stray end table before real figure',
    String.raw`\end{table}\begin{figure}\includegraphics{a.png}\label{fig:after}\end{figure}`,
    ['fig:after'],
  ],
  [
    'unterminated labelled figure before closed table keeps only table',
    String.raw`\begin{figure}\includegraphics{a.png}\label{fig:unclosed}\begin{table}\includegraphics{b.png}\label{tab:closed}\end{table}`,
    ['tab:closed'],
  ],
])('matches float scanner boundary cases: %s', (_name, tex, expectedLabels) => {
  expect([...figureIndex([tex]).keys()]).toEqual(expectedLabels)
})

it.each([
  ['\\allowbreak{}', 'a\\allowbreak{}b', 'ab'],
  ['{-}', 'A{-}-B', 'A–B'],
  ['\\pm', '1 \\pm 2', '1 ± 2'],
  ['\\times', '2 \\times 3', '2 × 3'],
  ['\\geq', 'x \\geq 1', 'x ≥ 1'],
  ['\\leq', 'x \\leq 1', 'x ≤ 1'],
  ['\\approx', 'x \\approx 1', 'x ≈ 1'],
  ['\\sim', 'x\\sim1', 'x 1'],
  ['\\%', '50\\%', '50%'],
  ['\\$', '\\$5', '$5'],
  ['\\&', 'A \\& B', 'A & B'],
  ['\\_', 'a\\_b', 'a_b'],
  ['\\#', '\\#1', '#1'],
  ['\\S', '\\S 2', '§ 2'],
  ['``', '``hi', '“hi'],
  ["''", "hi''", 'hi”'],
  ['---', 'a---b', 'a—b'],
  ['--', 'a--b', 'a–b'],
  ['~', 'p.~5', 'p. 5'],
  ['\\,', '5\\,ms', '5 ms'],
  ['\\ ', 'e.g.\\ foo', 'e.g. foo'],
])('applies clean() LaTeX replacement %s', (_token, raw, expected) => {
  const tex = `\\begin{figure}\\includegraphics{a.png}\\caption{${raw}}\\label{fig:rep}\\end{figure}`
  expect(figureIndex([tex]).get('fig:rep')?.caption).toBe(expected)
})

// hyperref/nameref writes the optional [short] title into .aux for \caption[short]{long}, so the unit rows above are the sole guard for [short] captions.
it.skipIf(!pdflatex && !requirePdflatex)('matches pdflatex hyperref/nameref .aux captions across all labelled thesis floats and edge cases', async () => {
  expect(pdflatex, pdflatexMissing).toBe(true)
  const root = path.join(appRoot(), 'examples/minimal-thesis')
  const sources = [await fs.readFile(FIXTURE, 'utf8'), ...(await readThesisTexFiles(root))]
  const indexablePath = /^(?:\.\/)?(?:[^/\s\0\\?#%:]+(?:\/[^/\s\0\\?#%:]+)*)\.(?:png|jpg|jpeg|gif|svg|pdf)$/i
  const realFloats: string[] = []
  for (const tex of sources) {
    for (const match of tex.matchAll(/\\begin\{(figure|table)\}([\s\S]*?)\\end\{\1\}/g)) {
      const rawSrc = match[2].match(/\\includegraphics(?:\[[^\]]*\])?\{([^}]+)\}/)?.[1]?.trim()
      const label = match[2].match(/\\label\{([^}]+)\}/)?.[1]
      if (!rawSrc || !label || !indexablePath.test(rawSrc)) continue
      if (rawSrc.replace(/^\.\//, '').split('/').some((s) => s === '.' || s === '..')) continue
      realFloats.push(match[0])
    }
  }
  expect(realFloats.length).toBeGreaterThan(0)

  const syntheticFloats = [
    String.raw`\begin{figure}\includegraphics{a.png}\caption{Outer \emph{inner \textbf{deep}} text.}\label{fig:oracle-nested}\end{figure}`,
    String.raw`\begin{figure}\includegraphics{a.png}\caption{\label{fig:oracle-inside} Inside caption text.}\end{figure}`,
    String.raw`\begin{figure}\includegraphics{a.png}\caption {Spaced opening brace.}\label{fig:oracle-space}\end{figure}`,
    String.raw`\begin{figure}\includegraphics{a.png}\caption{\label {fig:oracle-inner} Spaced label inside.}\label{fig:oracle-spaced-label}\end{figure}`,
    '\\begin{table}\\caption{Wrapped brace table caption.}\\includegraphics{a.png\n}\\label{tab:oracle-wrapped}\\end{table}',
  ]
  const allFloats = [...realFloats, ...syntheticFloats]
  const expectedLabels = new Set(allFloats.map((float) => float.match(/\\label\{([^}]+)\}/)![1]))
  expect(expectedLabels.size).toBeGreaterThan(syntheticFloats.length)
  const indexed = figureIndex([...sources, ...syntheticFloats])

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'chapter-caption-oracle-'))
  try {
    const body = allFloats.map((float, i) => `${float}\n${(i + 1) % 6 === 0 ? '\\clearpage\n' : ''}`).join('\n')
    writeDocument(dir, 'oracle', '\\PassOptionsToPackage{demo}{graphicx}\n', `\\chapter{Oracle}\n${body}`)
    const log = runPdflatex(dir, 'oracle')
    expect(log.match(/^! .*/gm)).toBeNull()

    const auxCaptions = parseAuxCaptions(await fs.readFile(path.join(dir, 'oracle.aux'), 'utf8'))
    const diffs: string[] = []
    for (const label of expectedLabels) {
      const fig = indexed.get(label)
      if (!fig) {
        diffs.push(`${label}: missing from figureIndex`)
        continue
      }
      const auxCaption = auxCaptions.get(label)
      if (auxCaption === undefined) {
        diffs.push(`${label}: missing in .aux`)
        continue
      }
      const fromParser = normalizeOracleCaption(fig.caption)
      const fromAux = normalizeOracleCaption(auxCaption)
      if (fromParser !== fromAux) {
        diffs.push(`${label}:\n  figureIndex: ${fromParser}\n  aux:         ${fromAux}`)
      }
    }
    for (const label of indexed.keys()) {
      if (!expectedLabels.has(label)) diffs.push(`${label}: unexpected label in figureIndex`)
    }
    expect(diffs, diffs.join('\n')).toEqual([])
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}, 60_000)

it('strips inline float environments inside experiment fields cleanly', () => {
  const tex = String.raw`\section{Experiment Map}
\subsection{December 2026: Inline Float}
\begin{itemize}
\item \textbf{Inline Float Check} (2026-12-03)
\begin{itemize}
\item \textbf{Result:} See \begin{figure}\includegraphics{a.png}\caption{Hidden cap}\label{fig:h}\end{figure} done.
\item \textbf{Verdict:} Pass.
\end{itemize}
\end{itemize}`
  const parsed = parseChapter(tex)
  expect(parsed.experiments[0].result).toBe('See done.')
})

const example = (era: string, group: string) => String.raw`\section{Experiment Map}
\subsection{${era}}
\subsubsection{${group}}
\begin{itemize}
\item \textbf{Barrier audit}
\end{itemize}`

it('derives safe dynamic lanes from chapter headings without clashing with the Other lane', () => {
  const parsed = parseChapter(example('December 2026 to January 2027: Humidity', 'Humidity audit'))
  const chapter = chapterLanes(parsed)
  expect(chapter.eras[0]).toMatchObject({ start: '2026-12', end: '2027-01' })
  expect(chapter.experiments[0].lane).toBe('humidity-audit')
  expect(chapter.lanes.at(-1)).toMatchObject({ id: 'humidity-audit', label: 'Humidity audit' })
  for (const label of ['other', '!!!', 'a - '.repeat(80)]) {
    const lane = chapterLanes(parseChapter(example('Undated', label))).experiments[0].lane
    expect(lane).toMatch(ID_PATTERN)
    expect(lane).not.toBe('other')
  }
  expect(chapterLanes(parseChapter(example('Humidity', '').replace('\\subsubsection{}', ''))).experiments[0]).toMatchObject({ lane: 'humidity', start: '' })
})

it('discovers the Experiment Map section in any thesis/plans/*.tex file when chapter-1.tex has none', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'chapter-discover-'))
  try {
    const plans = path.join(root, 'thesis/plans')
    await fs.mkdir(plans, { recursive: true })
    await fs.writeFile(path.join(plans, 'chapter-1.tex'), '\\chapter{Intro}\n\\section{Scope}\n')
    await fs.writeFile(path.join(plans, 'chapter-2.tex'), example('March 2026: Barriers', 'Thermal Sweep'))
    const chapter = await loadChapter(root)
    expect(chapter.source).toBe('thesis/plans/chapter-2.tex')
    expect(chapter.experiments).toHaveLength(1)
    expect(chapter.experiments[0]).toMatchObject({ id: 'barrier-audit', lane: 'thermal-sweep' })
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

it('returns an empty chapter when the file or section is missing and rejects a linked chapter', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'chapter-map-'))
  try {
    await fs.mkdir(path.join(root, 'thesis/plans'), { recursive: true })
    expect((await loadChapter(root)).experiments).toEqual([])
    expect(parseChapter('\\section{Other}').eras).toEqual([])
    await fs.symlink(FIXTURE, path.join(root, 'thesis/plans/chapter-1.tex'))
    await expect(loadChapter(root)).rejects.toThrow(/link/)
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

it('reuses unchanged snapshots and refreshes figure captions from prose', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'chapter-figures-'))
  try {
    const plans = path.join(root, 'thesis/plans')
    const prose = path.join(root, 'thesis/prose')
    await fs.mkdir(plans, { recursive: true })
    await fs.mkdir(prose)
    const fig = String.raw`\begin{figure}\includegraphics{summary.png}\caption{TR Figure 8: Aggregate results}\label{fig:summary}\end{figure}`
    const chapter = example('January 2027: Audit', 'Validation').replace('audit}', 'audit} Figure~\\ref{fig:summary}')
    await fs.writeFile(path.join(plans, 'chapter-1.tex'), chapter)
    const file = path.join(prose, 'chapter-1.tex')
    await fs.writeFile(file, fig)
    const first = await loadChapter(root)
    expect(first.experiments[0].figures).toEqual([{ src: 'summary.png', caption: 'TR Figure 8: Aggregate results' }])
    expect(await loadChapter(root)).toBe(first)
    await fs.writeFile(file, fig.replace('Aggregate results', 'Revised results'))
    const next = await loadChapter(root)
    expect(next.rev).not.toBe(first.rev)
    expect(next.experiments[0].figures[0].caption).toContain('Revised')
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

it('scans adversarial float inputs and repeated titles in linear time and enforces MAX_TEX_BYTES with file context', async () => {
  const unclosed = '\\begin{figure}\n'.repeat(130_000) +
    String.raw`\begin{table}\includegraphics{transfer-report/tr-fig-01.png}\caption{TR Table 1: \emph{Clean}}\label{tab:clean}\end{table}` +
    '\n' + example('January 2027: Audit', 'Validation')
  const t0 = performance.now()
  const figs = figureIndex([unclosed])
  const parsedUnclosed = parseChapter(unclosed, figs)
  expect(performance.now() - t0).toBeLessThan(1000)
  expect(figs.get('tab:clean')).toEqual({ src: 'transfer-report/tr-fig-01.png', caption: 'TR Table 1: Clean' })
  expect(parsedUnclosed.experiments).toHaveLength(1)

  const emptyFigures = '\\begin{figure}\\end{figure}\n'.repeat(70_000)
  const tStray = performance.now()
  expect(figureIndex([emptyFigures + '\\end{table}\n']).size).toBe(0)
  expect(performance.now() - tStray).toBeLessThan(1000)

  const trailingTable = String.raw`\begin{table}\includegraphics{transfer-report/tr-tab-01.png}\caption{Trailing}\label{tab:end}\end{table}`
  const tTrail = performance.now()
  const trailFigs = figureIndex([emptyFigures + trailingTable])
  expect(performance.now() - tTrail).toBeLessThan(1000)
  expect(trailFigs.get('tab:end')).toEqual({ src: 'transfer-report/tr-tab-01.png', caption: 'Trailing' })

  const repeated = '\\section{Experiment Map}\n\\subsection{December 2026: Stress}\n\\begin{itemize}\n' +
    '\\item \\textbf{Repeated Experiment}\n'.repeat(5_000) +
    '\\end{itemize}\n'
  const tRep = performance.now()
  const parsedRepeated = parseChapter(repeated)
  expect(performance.now() - tRep).toBeLessThan(1000)
  expect(parsedRepeated.experiments).toHaveLength(5_000)
  expect(parsedRepeated.experiments[0].id).toBe('repeated-experiment')
  expect(parsedRepeated.experiments[4_999].id).toBe('repeated-experiment-5000')

  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'chapter-oversized-'))
  try {
    await fs.mkdir(path.join(root, 'thesis/plans'), { recursive: true })
    await fs.mkdir(path.join(root, 'thesis/prose'), { recursive: true })
    await fs.writeFile(path.join(root, 'thesis/plans/chapter-1.tex'), 'a'.repeat(MAX_TEX_BYTES))
    expect((await loadChapter(root)).experiments).toEqual([])
    await fs.writeFile(path.join(root, 'thesis/prose/oversized.tex'), 'a'.repeat(MAX_TEX_BYTES + 1))
    await expect(loadChapter(root)).rejects.toThrow(new RegExp(`thesis/prose/oversized\\.tex.*${MAX_TEX_BYTES}`))
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

it('handles commented itemize closures, nested braces in headings and non-calendar date typos without crashing layout', async () => {
  const { addMonths, layoutTimeline } = await import('../domain/timeline-layout.ts')
  const tex = String.raw`\section{Experiment Map}
\subsection{December 2026: \texttt{Humidity} Screening}
\begin{itemize}
\item \textbf{First audit} (2026-13)
\begin{itemize}
\item \textbf{Question:} First question.
% \end{itemize}
\item \textbf{Verdict:} Pass.
\end{itemize}
\item \textbf{Second audit} (2026-00)
\begin{itemize}
\item \textbf{Question:} Second question.
\item \textbf{Verdict:} Fail.
\end{itemize}
\end{itemize}`
  const chapter = chapterLanes(parseChapter(tex))
  expect(chapter.experiments.map((e) => [e.id, e.status, e.lane, e.month])).toEqual([
    ['first-audit', 'pass', 'humidity-screening', '2026-12'],
    ['second-audit', 'fail', 'humidity-screening', '2026-12'],
  ])
  expect(chapter.lanes.at(-1)).toMatchObject({ id: 'humidity-screening', label: 'Humidity Screening' })
  expect(addMonths('0999-05', 1)).toBe('0999-06')
  const layout = layoutTimeline(
    chapter.experiments.map((e) => ({ key: `exp:${e.id}`, lane: e.lane, month: e.month })),
    { itemWidth: 180, itemHeight: 54, gap: 8, lanePadding: 8, rowsPerLane: 3, minMonthWidth: 196, breakWidth: 64, collapseEmptyRunOf: 3 },
    chapter.lanes,
  )
  expect(layout.placements.size).toBe(2)
})
