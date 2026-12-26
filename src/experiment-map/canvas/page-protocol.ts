export const PAGE_TOOLS = ['snapshot', 'query', 'act'] as const
export type PageTool = (typeof PAGE_TOOLS)[number]

export const PAGE_EVENTS = {
  hello: 'page:hello',
  focus: 'page:focus',
  call: 'page:call',
  reply: 'page:reply',
} as const

export const PAGE_ID_PATTERN = /^[A-Za-z0-9-]{1,64}$/

export interface PageHello {
  pageId: string
  token: string
  focused: boolean
}

export interface PageFocus {
  pageId: string
  token: string
}

export interface PageCall {
  id: string
  tool: PageTool
  input: unknown
}

export type PageReply = { id: string; ok: true; output: unknown } | { id: string; ok: false; error: string }

export const PAGE_TIMEOUT_MS: Record<PageTool, number> = { snapshot: 10_000, query: 10_000, act: 30_000 }

export const LIVE_PATH = '/api/canvas/events'
export const PAGE_POST_PATH = '/api/canvas/page'
export const LIVE_EVENTS = { ready: 'ready', update: 'canvas:update', chapterUpdate: 'chapter:update', call: 'page:call' } as const
export interface LiveReady {
  conn: string
  boot: string
}
export type PageMessage =
  | { conn: string; event: 'page:hello'; data: PageHello }
  | { conn: string; event: 'page:focus'; data: PageFocus }
  | { conn: string; event: 'page:reply'; data: PageReply }
