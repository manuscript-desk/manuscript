import { MIN_CELL, isRecordedCard, type Canvas, type ExternalEvidence, type Run } from './types.ts'

export const STRING_LIMIT = 2000

export function safeKey(key: string): string {
  return /^[A-Za-z0-9_.-]{1,64}$/.test(key) && privacyTextErrors(key).length === 0 ? key : '(key)'
}

const SECTION_PHRASES = ['CLINICAL HISTORY', 'MEDICATIONS', 'REASON FOR STUDY', 'INTRODUCTION', 'DESCRIPTION OF THE RECORD', 'HEART RATE', 'TECHNICAL DIFFICULTIES', 'IMPRESSION', 'CLINICAL CORRELATION']
const SECTION_HEADER = new RegExp(`\\b(?:${SECTION_PHRASES.map((p) => p.replace(/ /g, '\\s+')).join('|')})\\s*:`, 'i')

const NOUNS = ['patients?', 'pts?', 'subjects?', 'participants?', 'people', 'persons?', 'individuals?', 'child(?:ren)?', 'adults?', 'infants?', 'neonates?', 'men', 'women', 'males?', 'females?', 'sessions?', 'recordings?', 'cases?', 'controls?', 'files?']
const NOUN = `(?:${NOUNS.join('|')})`
const NOUN_TOKEN = new RegExp(`^${NOUN}$`)
const SMALL = `[1-${MIN_CELL - 1}]`
const SMALL_OR_WORD = `(?:${SMALL}|one|two|three|four)`
const NOT_DECIMAL = '(?![.,]?\\d)'
const BEFORE_NUMBER = '(?<![\\w.,/])'
const WORDS = "(?:[a-z'-]+\\s+){0,2}"
const SMALL_COUNT = new RegExp(
  [
    `${BEFORE_NUMBER}${SMALL_OR_WORD}${NOT_DECIMAL}\\s+${WORDS}${NOUN}\\b`,
    `(?<!\\w)n\\s*[=:]\\s*${SMALL}${NOT_DECIMAL}`,
    `\\b${NOUN}\\s*(?:[=:]\\s*${SMALL}${NOT_DECIMAL}|\\(\\s*${SMALL}\\s*\\))`,
    `${BEFORE_NUMBER}${SMALL}\\s*/\\s*\\d+${NOT_DECIMAL}\\s+${WORDS}${NOUN}\\b`,
    `${BEFORE_NUMBER}${SMALL_OR_WORD}${NOT_DECIMAL}\\s+of\\s+\\d+${NOT_DECIMAL}\\s+${WORDS}${NOUN}\\b`,
  ].join('|'),
  'i',
)
const COUNT_TOKENS = new Set(['n', 'num', 'count', 'counts', 'support', 'pts'])
const COUNT_PREFIX = /^n(test|train|val|pos|neg|pat|subj)/i
const ZERO_WIDTH = /[\u200B-\u200D\u2060\uFEFF]/g

function namesCount(key: string): boolean {
  const tokens = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[\s_.-]+/)
    .filter(Boolean)
    .map((t) => t.toLowerCase())
  return tokens.some((t) => COUNT_TOKENS.has(t) || NOUN_TOKEN.test(t) || COUNT_PREFIX.test(t))
}

const TEXT_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\b[a-z]{8}_s\d{3}(_t\d{3})?\b/i, 'looks like a TUH session or subject name'],
  [/\baaa[a-z]{5}\b/i, 'looks like a TUH subject name'],
  [/\bs\d{3}_\d{4}(?:_\d{2}){2}\b/i, 'looks like a TUH session name'],
  [/\.(edf|bdf|fif|set|vhdr|eeg)\b/i, 'looks like a raw recording file name'],
  [/\b\d{3}[ -]?\d{3}[ -]?\d{4}\b/, 'looks like a ten-digit identifier'],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/, 'looks like an email address'],
  [SECTION_HEADER, 'looks like clinical report text'],
  [SMALL_COUNT, `names a count below the minimum cell size ${MIN_CELL}`],
]

export function privacyTextErrors(text: string): string[] {
  const plain = text.normalize('NFKC').replace(ZERO_WIDTH, '')
  const out = TEXT_RULES.filter(([re]) => re.test(plain)).map(([, why]) => why)
  if (text.length > STRING_LIMIT) out.push(`is longer than ${STRING_LIMIT} characters`)
  return out
}

function walkStrings(value: unknown, path: string, visit: (text: string, path: string) => void) {
  if (typeof value === 'string') visit(value, path)
  else if (Array.isArray(value)) value.forEach((v, i) => walkStrings(v, `${path}[${i}]`, visit))
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) walkStrings(v, `${path}.${k}`, visit)
}

const checkText = (errors: string[]) => (text: string, path: string) => {
  for (const why of privacyTextErrors(text)) errors.push(`${path}: ${why}`)
}

export const safeRelativePath = (s: string) => /^[A-Za-z0-9._/-]+$/.test(s) && s.split('/').every((part) => part !== '' && part !== '.' && part !== '..')

export function checkMeasurementPrivacy(run: Run | ExternalEvidence, p: string): string[] {
  const errors: string[] = []
  const check = checkText(errors)
  const { metrics, counts, ...plain } = run
  walkStrings(plain, p, check)
  const rp = run.results_path
  if (!safeRelativePath(rp)) errors.push(`${p}.results_path: must be a relative path of safe characters`)
  for (const [k, v] of Object.entries(counts ?? {})) {
    const sk = safeKey(k)
    check(k, `${p}.counts.${sk}`)
    if (!Number.isInteger(v) || v < MIN_CELL) errors.push(`${p}.counts.${sk}: below the minimum cell size ${MIN_CELL}`)
  }
  for (const [k, v] of Object.entries(metrics ?? {})) {
    const sk = safeKey(k)
    check(k, `${p}.metrics.${sk}`)
    if (!Number.isFinite(v)) errors.push(`${p}.metrics.${sk}: must be finite`)
    if (namesCount(k)) errors.push(`${p}.metrics.${sk}: names a count, so put it in counts`)
  }
  return errors
}

export function privacyErrors(canvas: Canvas): string[] {
  const errors: string[] = []
  const check = checkText(errors)
  const { board } = canvas
  walkStrings(board.lanes, 'board.lanes', check)
  walkStrings(board.stickies, 'board.stickies', check)
  walkStrings(board.edges, 'board.edges', check)
  walkStrings(board.hidden, 'board.hidden', check)
  for (const key of Object.keys(board.layout)) check(key, 'board.layout.(key)')
  for (const [i, card] of canvas.cards.entries()) {
    const label = safeKey(card.id)
    const at = label === '(key)' ? `cards[${i}]` : `cards/${label}`
    if (isRecordedCard(card)) {
      const { evidence, ...rest } = card
      walkStrings(rest, at, check)
      errors.push(...checkMeasurementPrivacy(evidence, `${at}.evidence`))
    } else {
      const { runs, ...rest } = card
      walkStrings(rest, at, check)
      runs.forEach((run, i) => errors.push(...checkMeasurementPrivacy(run, `${at} runs[${i}]`)))
    }
  }
  return errors
}
