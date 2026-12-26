import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { serveFigure } from '../server/figures.ts'

let base: string
let figures: string

beforeAll(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'figures-test-')))
  figures = path.join(base, 'figures')
  fs.mkdirSync(path.join(figures, 'supplement'), { recursive: true })
  fs.writeFileSync(path.join(figures, 'supplement/a.png'), 'png-bytes')
  fs.writeFileSync(path.join(figures, 'supplement/b.svg'), '<svg onload="alert(1)"/>')
  fs.writeFileSync(path.join(figures, 'supplement/c.tex'), 'tex')
  fs.writeFileSync(path.join(base, 'secret.png'), 'secret')
  fs.symlinkSync(path.join(base, 'secret.png'), path.join(figures, 'supplement/link.png'))
  fs.symlinkSync(base, path.join(figures, 'out'))
})

afterAll(() => fs.rmSync(base, { recursive: true, force: true }))

const get = (segments: string[], headers: Record<string, string> = {}) =>
  serveFigure(new Request('http://127.0.0.1/figures/x', { headers: { host: '127.0.0.1', ...headers } }), figures, segments)

describe('figures route', () => {
  it('serves an allowed image with the locked-down headers', async () => {
    const r = await get(['supplement', 'a.png'])
    expect(r.status).toBe(200)
    expect(await r.text()).toBe('png-bytes')
    expect(r.headers.get('content-type')).toBe('image/png')
    expect(r.headers.get('x-content-type-options')).toBe('nosniff')
    expect(r.headers.get('content-security-policy')).toBe("sandbox; default-src 'none'; style-src 'unsafe-inline'")
    expect(r.headers.get('cache-control')).toBe('no-cache')
  })

  it('serves an SVG under the sandbox policy', async () => {
    const r = await get(['supplement', 'b.svg'])
    expect(r.status).toBe(200)
    expect(r.headers.get('content-type')).toBe('image/svg+xml')
    expect(r.headers.get('content-security-policy')).toContain('sandbox')
  })

  it.each([
    [['..', 'secret.png']],
    [['supplement', '..', '..', 'secret.png']],
    [['supplement', '..%2f..%2fsecret.png']],
    [['/etc/passwd']],
    [['supplement', 'a.png\0.png']],
    [['supplement', '']],
    [['supplement', 'a.png/']],
    [['supplement', 'c.tex']],
    [['supplement', 'missing.png']],
    [['supplement', 'link.png']],
    [['out', 'secret.png']],
    [[]],
    [['supplement']],
  ])('refuses %j with 404', async (segments) => {
    expect((await get(segments)).status).toBe(404)
  })

  it('refuses a foreign host and a cross-site request with 403', async () => {
    expect((await get(['supplement', 'a.png'], { host: 'evil.example' })).status).toBe(403)
    expect((await get(['supplement', 'a.png'], { 'sec-fetch-site': 'cross-site' })).status).toBe(403)
    expect((await get(['supplement', 'a.png'], { origin: 'http://evil.example' })).status).toBe(403)
    expect((await get(['supplement', 'a.png'], { 'sec-fetch-site': 'same-origin' })).status).toBe(200)
  })
})
