import { currentControls } from "@/lib/ui-drive/current-controls";
import { createAgent } from '@ui-sdk/react/agent'

import { connectLive, currentConn, on, onUp, post, readBoardToken } from './live.ts'
import { LIVE_EVENTS, PAGE_EVENTS, PAGE_TOOLS, type PageCall, type PageReply, type PageTool } from './page-protocol.ts'

type MapAgent = ReturnType<typeof createAgent>

// No options on purpose: without `allow`, a press on a data-agent-confirm part throws "Needs a person".
let agent: MapAgent | null = null

export function getMapAgent(): MapAgent | null {
  if (typeof window === 'undefined') return null
  agent ??= currentControls(createAgent())
  return agent
}

const isPageTool = (tool: string): tool is PageTool => (PAGE_TOOLS as readonly string[]).includes(tool)

async function run(call: PageCall, signal: AbortSignal): Promise<PageReply> {
  try {
    if (signal.aborted) throw new Error('The board page has closed.')
    if (!isPageTool(call.tool)) throw new Error(`Unknown page tool "${call.tool}". Use ${PAGE_TOOLS.join(', ')}.`)
    const bridge = getMapAgent()
    if (!bridge) throw new Error('The board page has no browser.')
    const output = call.tool === 'act'
      ? await bridge.act(call.input as Parameters<MapAgent['act']>[0], { signal })
      : await (bridge[call.tool] as (input: unknown) => unknown)(call.input)
    if (signal.aborted) throw new Error('The board page has closed.')
    return { id: call.id, ok: true, output }
  } catch (e) {
    return { id: call.id, ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

export function connectPage(): () => void {
  if (typeof window === 'undefined') return () => {}
  const token = readBoardToken()
  if (!token) return () => {}
  const pageId = crypto.randomUUID()
  const lifetime = new AbortController()

  const hello = () => {
    const conn = currentConn()
    if (conn) void post({ conn, event: PAGE_EVENTS.hello, data: { pageId, token, focused: document.hasFocus() } })
  }
  const focus = () => {
    const conn = currentConn()
    if (conn) void post({ conn, event: PAGE_EVENTS.focus, data: { pageId, token } })
  }
  const onVisible = () => document.visibilityState === 'visible' && focus()

  const release = connectLive()
  const offUp = onUp(hello)
  const offCall = on(LIVE_EVENTS.call, async (data) => {
    const conn = currentConn()
    const reply = await run(data as PageCall, lifetime.signal)
    if (conn) void post({ conn, event: PAGE_EVENTS.reply, data: reply })
  })
  window.addEventListener('focus', focus)
  document.addEventListener('visibilitychange', onVisible)

  return () => {
    lifetime.abort()
    window.removeEventListener('focus', focus)
    document.removeEventListener('visibilitychange', onVisible)
    offCall()
    offUp()
    release()
  }
}
