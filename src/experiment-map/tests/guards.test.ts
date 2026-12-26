import { describe, expect, it } from 'vitest'
import { crossSite, guardPasses, hostPasses, pageGuardPasses, pageMessage, tokenMatches, tokenPasses } from '../server/guards.ts'

const PORT = 3456
const h = (init: Record<string, string>) => new Headers(init)
const json = { 'content-type': 'application/json' }
const TOKEN = 'a'.repeat(64)

describe('hostPasses', () => {
  it.each([
    [{ host: '127.0.0.1:3456' }, PORT, true],
    [{ host: 'localhost:3456' }, PORT, true],
    [{ host: '127.0.0.1' }, PORT, true],
    [{ host: '127.0.0.1:3456' }, null, true],
    [{ host: '127.0.0.1:1' }, PORT, false],
    [{ host: 'evil.example:3456' }, PORT, false],
    [{ host: '127.0.0.1.evil.example' }, PORT, false],
    [{ host: 'user@127.0.0.1:3456' }, PORT, false],
    [{ host: '' }, PORT, false],
    [{}, PORT, false],
  ] as const)('%j with port %s gives %s', (headers, port, expected) => {
    expect(hostPasses(h(headers), port)).toBe(expected)
  })
})

describe('guardPasses', () => {
  const origin = `http://127.0.0.1:${PORT}`
  const host = `127.0.0.1:${PORT}`
  it.each([
    ['GET', { host }, true],
    ['GET', { host, origin }, true],
    ['GET', { host, origin: `http://localhost:${PORT}` }, true],
    ['GET', { host, origin: 'http://evil.example' }, false],
    ['GET', { host, origin: `http://127.0.0.1:${PORT + 1}` }, false],
    ['GET', { host: 'evil.example' }, false],
    ['POST', { host, origin, ...json }, true],
    ['POST', { host, origin, 'content-type': 'application/json; charset=utf-8' }, true],
    ['POST', { host, ...json }, false],
    ['POST', { host, origin }, false],
    ['POST', { host, origin, 'content-type': 'text/plain' }, false],
    ['POST', { host, origin, 'content-type': 'application/jsonx' }, false],
    ['POST', { host, origin: 'http://evil.example', ...json }, false],
  ] as const)('%s %j gives %s', (method, headers, expected) => {
    expect(guardPasses(method, h(headers), PORT)).toBe(expected)
  })

  it('refuses every Origin when the port is unknown', () => {
    expect(guardPasses('GET', h({ host, origin }), null)).toBe(false)
    expect(guardPasses('GET', h({ host }), null)).toBe(true)
  })
})

describe('pageGuardPasses', () => {
  const host = `127.0.0.1:${PORT}`
  it.each([
    [{ host, ...json }, true],
    [{ host: `localhost:${PORT}`, ...json }, true],
    [{ host, origin: `http://${host}`, ...json }, false],
    [{ host, 'sec-fetch-site': 'none', ...json }, false],
    [{ host, 'sec-fetch-mode': 'cors', ...json }, false],
    [{ host: 'evil.example', ...json }, false],
    [{ host: `127.0.0.1:${PORT + 1}`, ...json }, false],
    [{ host, 'content-type': 'text/plain' }, false],
    [{ host }, false],
  ] as const)('%j gives %s', (headers, expected) => {
    expect(pageGuardPasses(h(headers), PORT)).toBe(expected)
  })
})

describe('crossSite', () => {
  it.each([
    [undefined, false],
    ['same-origin', false],
    ['same-site', true],
    ['cross-site', true],
    ['none', true],
  ] as const)('sec-fetch-site %s gives %s', (site, expected) => {
    expect(crossSite(h(site ? { 'sec-fetch-site': site } : {}))).toBe(expected)
  })
})

describe('tokens', () => {
  it('matches only the exact token', () => {
    expect(tokenMatches(TOKEN, TOKEN)).toBe(true)
    expect(tokenMatches('b'.repeat(64), TOKEN)).toBe(false)
    expect(tokenMatches(TOKEN.slice(1), TOKEN)).toBe(false)
    expect(tokenMatches('', TOKEN)).toBe(false)
    expect(tokenMatches(undefined, TOKEN)).toBe(false)
    expect(tokenMatches(7, TOKEN)).toBe(false)
    expect(tokenMatches('', '')).toBe(false)
  })

  it('reads the x-board-token header', () => {
    expect(tokenPasses(h({ 'x-board-token': TOKEN }), TOKEN)).toBe(true)
    expect(tokenPasses(h({}), TOKEN)).toBe(false)
    expect(tokenPasses(h({ 'x-board-token': 'nope' }), TOKEN)).toBe(false)
  })

  it('accepts a page message only with a good id and token', () => {
    expect(pageMessage({ pageId: 'tab-1', token: TOKEN, focused: true }, TOKEN)).toEqual({ pageId: 'tab-1', focused: true })
    expect(pageMessage({ pageId: 'tab-1', token: TOKEN }, TOKEN)).toEqual({ pageId: 'tab-1', focused: false })
    for (const bad of [null, 7, 'x', [], {}, { pageId: null }, { pageId: '../x', token: TOKEN }, { pageId: 'a', token: 'f'.repeat(64) }, { pageId: 'a'.repeat(65), token: TOKEN }]) {
      expect(pageMessage(bad, TOKEN)).toBeNull()
    }
  })
})
