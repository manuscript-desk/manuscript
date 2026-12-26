import { describe, expect, it } from 'vitest'
import * as canvas from '../../app/api/canvas/[[...path]]/route.ts'
import * as page from '../../app/api/page/[[...path]]/route.ts'
import * as figures from '../../app/figures/[...path]/route.ts'

describe('route files', () => {
  it.each([
    ['canvas', canvas],
    ['page', page],
    ['figures', figures],
  ] as const)('%s is never cached', (_name, route) => {
    expect(route.dynamic).toBe('force-dynamic')
  })

  it.each([
    ['canvas', canvas],
    ['page', page],
  ] as const)('%s exports every method the board api answers', (_name, route) => {
    for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const) {
      expect(typeof route[method]).toBe('function')
    }
  })

  it('serves figures on GET only', () => {
    expect(typeof figures.GET).toBe('function')
    expect(Object.keys(figures).sort()).toEqual(['GET', 'dynamic'])
  })
})
