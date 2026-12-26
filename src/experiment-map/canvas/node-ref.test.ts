import { describe, expect, it } from 'vitest'

import { parseNodeRef, resolveNode } from './node-ref.ts'

describe('parseNodeRef', () => {
  it('reads experiment and card ids', () => {
    expect(parseNodeRef('exp:two-stage-1')).toEqual({ kind: 'experiment', id: 'two-stage-1' })
    expect(parseNodeRef('card:t-idea')).toEqual({ kind: 'card', id: 't-idea' })
  })

  it('refuses other prefixes and empty ids', () => {
    expect(parseNodeRef('sticky:abc')).toBeNull()
    expect(parseNodeRef('exp:')).toBeNull()
    expect(parseNodeRef('')).toBeNull()
  })
})

describe('resolveNode', () => {
  const known = ['exp:a', 'card:b']

  it('returns a known id', () => {
    expect(resolveNode('card:b', known)).toBe('card:b')
  })

  it('names the missing item', () => {
    expect(() => resolveNode('exp:zzz', known)).toThrow('No experiment "zzz" on the canvas.')
    expect(() => resolveNode('card:zzz', known)).toThrow('No card "zzz" on the canvas.')
  })

  it('explains an id without a prefix', () => {
    expect(() => resolveNode('b', known)).toThrow('Write exp:<id> for an experiment or card:<id> for a card.')
  })
})
