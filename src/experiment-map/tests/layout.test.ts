import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '..')
const VIEWPORT_VARIANT = /(?<=[\s"'`])(?:max-)?(?:sm|md|lg|xl|2xl):[\w[-]/g
// A viewport variant that overrides a shadcn default on one input, not a layout rule.
const ALLOWED = new Set(['views/board/label-edge.tsx:md:t'])

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) return e.name === 'tests' ? [] : sources(full)
    return full.endsWith('.tsx') ? [full] : []
  })
}

describe('map layout', () => {
  it('answers to the width of the map area and never to the window', () => {
    const found: string[] = []
    for (const file of sources(ROOT)) {
      const rel = path.relative(ROOT, file)
      for (const match of fs.readFileSync(file, 'utf8').matchAll(VIEWPORT_VARIANT)) {
        if (!ALLOWED.has(`${rel}:${match[0]}`)) found.push(`${rel}: ${match[0]}`)
      }
    }
    expect(found).toEqual([])
  })

  it('places the save notice inside the map area, not on the window', () => {
    const notice = fs.readFileSync(path.join(ROOT, 'components/canvas-notice.tsx'), 'utf8')
    expect(notice).not.toMatch(/\bfixed\b/)
    expect(notice).toMatch(/\babsolute\b/)
  })

  it('makes the map root a container that the notice can sit in', () => {
    const app = fs.readFileSync(path.join(ROOT, 'App.tsx'), 'utf8')
    expect(app).toMatch(/className="@container relative /)
  })

  it('keeps the header toolbar wrapping until the map area is wide enough for it in one row', () => {
    const header = fs.readFileSync(path.join(ROOT, 'App.tsx'), 'utf8')
    const filters = fs.readFileSync(path.join(ROOT, 'components/filter-bar.tsx'), 'utf8')
    for (const source of [header, filters]) {
      expect(source).not.toMatch(/@(?:[3-7]?xl|[2-6]xl):flex-nowrap/)
      expect(source).toMatch(/@\[90rem\]:flex-nowrap/)
    }
  })
})
