import type { WorkspaceUnavailable } from './index.ts'

export function workspaceUnavailableData(error: WorkspaceUnavailable) {
  const { reason, detail } = error.status
  return { code: 'workspace-unavailable' as const, reason, detail }
}

export function workspaceUnavailableResponse(error: WorkspaceUnavailable, method?: string, canvas = false): Response {
  const data = workspaceUnavailableData(error)
  const init = { status: 503, headers: { 'Cache-Control': 'no-store' } }
  return method === 'HEAD' ? new Response(null, init)
    : Response.json({ ...data, error: data.detail, ...(canvas ? { errors: [data.detail] } : {}) }, init)
}
