export type OpenNode = { kind: 'experiment' | 'card'; id: string }

const PATTERN = /^(exp|card):(.+)$/

export function parseNodeRef(ref: string): OpenNode | null {
  const m = PATTERN.exec(ref)
  if (!m) return null
  return m[1] === 'exp' ? { kind: 'experiment', id: m[2] } : { kind: 'card', id: m[2] }
}

export function resolveNode(ref: string, known: readonly string[]): string {
  if (known.includes(ref)) return ref
  const parsed = parseNodeRef(ref)
  const hint = parsed
    ? `No ${parsed.kind} "${parsed.id}" on the canvas.`
    : `"${ref}" is not an item id. Write exp:<id> for an experiment or card:<id> for a card.`
  throw new Error(`${hint} Query the Canvas items for the ids that exist.`)
}
