import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react'

import { connectLive, on, onDown, onUp, readBoardToken } from './live.ts'
import { INITIAL_MERGE, mergeReducer, projected } from './merge.ts'
import { useChapter } from '@/experiment-map/chapter/client'
import { mergedLanes } from './lanes.ts'
import { LIVE_EVENTS } from './page-protocol.ts'
import type { CanvasSnapshot, Lane, Op } from './types.ts'

export type CanvasStatus = 'loading' | 'ready' | 'offline' | 'unreadable'
export type ApplyResult = { ok: true } | { ok: false; code: 'invalid' | 'forbidden' | 'conflict' | 'offline'; errors: string[] }

interface CanvasContext {
  status: CanvasStatus
  offline: boolean
  unreadable: string[] | null
  snapshot: CanvasSnapshot
  lanes: Lane[]
  apply: (ops: Op[], options?: { quiet?: boolean }) => Promise<ApplyResult>
  notice: string[] | null
  dismissNotice: () => void
}

export const EMPTY_SNAPSHOT: CanvasSnapshot = {
  rev: '',
  seq: 0,
  board: { version: 1, lanes: [], hidden: [], layout: {}, stickies: [], edges: [] },
  cards: [],
}

const OFFLINE_ERROR = 'The server did not answer. Start Manuscript with npm run dev in the manuscript folder.'
const STATIC_ERROR = 'This page has no board token, so it cannot save. Reload the page from the running server.'
const RETRY_MS = 3000

const Ctx = createContext<CanvasContext | null>(null)

async function readJson(res: Response): Promise<Record<string, unknown> | null> {
  try {
    return (await res.json()) as Record<string, unknown>
  } catch {
    return null
  }
}

export function CanvasProvider({ children }: { children: ReactNode }) {
  const chapter = useChapter()
  const [state, dispatch] = useReducer(mergeReducer, INITIAL_MERGE)
  const [reachable, setReachable] = useState<boolean | null>(null)
  const [unreadable, setUnreadable] = useState<string[] | null>(null)
  const [notice, setNotice] = useState<string[] | null>(null)
  const counter = useRef(0)
  const token = useRef<string | null | undefined>(undefined)

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/canvas')
      const json = await readJson(res)
      if (res.status === 500 && json?.code === 'unreadable') {
        const errors = Array.isArray(json.errors) ? (json.errors as unknown[]).filter((e): e is string => typeof e === 'string') : []
        setUnreadable(errors.length ? errors : ['A board file could not be read.'])
        setReachable(true)
        return
      }
      if (!res.ok || !json) throw new Error('no snapshot')
      dispatch({ type: 'snapshot', snapshot: json as unknown as CanvasSnapshot })
      setUnreadable(null)
      setReachable(true)
    } catch {
      setReachable(false)
    }
  }, [])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the first fetch of the snapshot sets the state it reads
    void load()
  }, [load])

  useEffect(() => {
    if (reachable !== false && !unreadable) return
    const timer = window.setInterval(() => void load(), RETRY_MS)
    return () => window.clearInterval(timer)
  }, [reachable, unreadable, load])

  useEffect(() => {
    const release = connectLive()
    const offUpdate = on(LIVE_EVENTS.update, (snapshot) => dispatch({ type: 'snapshot', snapshot: snapshot as CanvasSnapshot }))
    const offDown = onDown(() => setReachable(false))
    const offUp = onUp(() => void load())
    return () => {
      offUpdate()
      offDown()
      offUp()
      release()
    }
  }, [load])

  const apply = useCallback(async (ops: Op[], options?: { quiet?: boolean }): Promise<ApplyResult> => {
    const fail = (result: Extract<ApplyResult, { ok: false }>) => {
      if (!options?.quiet) setNotice(result.errors)
      return result
    }
    setNotice(null)
    token.current = token.current ?? readBoardToken()
    if (!token.current) return fail({ ok: false, code: 'forbidden', errors: [STATIC_ERROR] })
    const id = ++counter.current
    dispatch({ type: 'pend', pending: { id, ops } })
    try {
      const res = await fetch('/api/canvas/ops', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Board-Token': token.current },
        body: JSON.stringify({ ops }),
      })
      const json = await readJson(res)
      setReachable(true)
      if (res.ok && json) {
        dispatch({ type: 'settle', id, snapshot: json as unknown as CanvasSnapshot })
        return { ok: true }
      }
      const snapshot = res.status === 409 ? (json?.snapshot as CanvasSnapshot | undefined) : undefined
      dispatch({ type: 'settle', id, snapshot })
      const code = res.status === 409 ? 'conflict' : res.status === 400 ? 'invalid' : 'forbidden'
      const errors = Array.isArray(json?.errors) && json.errors.length ? (json.errors as string[]) : ['The server refused the change.']
      return fail({ ok: false, code, errors })
    } catch {
      dispatch({ type: 'settle', id })
      setReachable(false)
      return fail({ ok: false, code: 'offline', errors: [OFFLINE_ERROR] })
    }
  }, [])

  const snapshot = useMemo(() => projected(state, new Date().toISOString()), [state])
  const lanes = useMemo(() => mergedLanes(chapter, snapshot ?? EMPTY_SNAPSHOT), [chapter, snapshot])
  const status: CanvasStatus = snapshot ? 'ready' : unreadable ? 'unreadable' : reachable === false ? 'offline' : 'loading'
  const offline = reachable === false

  const value = useMemo<CanvasContext>(
    () => ({ status, offline, unreadable, snapshot: snapshot ?? EMPTY_SNAPSHOT, lanes, apply, notice, dismissNotice: () => setNotice(null) }),
    [status, offline, unreadable, snapshot, lanes, apply, notice],
  )
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useCanvas(): CanvasContext {
  const v = useContext(Ctx)
  if (!v) throw new Error('useCanvas must be used inside CanvasProvider')
  return v
}
