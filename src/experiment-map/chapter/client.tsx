'use client'

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { connectLive, on, onUp } from '../canvas/live.ts'
import { LIVE_EVENTS } from '../canvas/page-protocol.ts'
import type { ChapterSnapshot } from './types.ts'

const RETRY_MS = 2_000
const Context = createContext<ChapterSnapshot | null>(null)

export function ChapterProvider({ children }: { children: ReactNode }) {
  const [chapter, setChapter] = useState<ChapterSnapshot | null>(null)
  const [error, setError] = useState(false)
  useEffect(() => {
    let request: AbortController | undefined
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    const refresh = async () => {
      clearTimeout(retryTimer)
      request?.abort()
      const current = request = new AbortController()
      try {
        const response = await fetch('/api/canvas/chapter', { cache: 'no-store', signal: current.signal })
        if (!response.ok) throw new Error('Chapter unavailable')
        const next: ChapterSnapshot = await response.json()
        if (!current.signal.aborted) { setChapter(next); setError(false) }
      } catch {
        if (!current.signal.aborted) {
          setError(true)
          retryTimer = setTimeout(() => void refresh(), RETRY_MS)
        }
      }
    }
    const release = connectLive()
    void refresh()
    const offChange = on(LIVE_EVENTS.chapterUpdate, refresh)
    const offUp = onUp(refresh)
    return () => { clearTimeout(retryTimer); offChange(); offUp(); request?.abort(); release() }
  }, [])
  return (
    <Context.Provider value={chapter}>
      {error && <p role="alert">Could not refresh the chapter. Reload the Experiment Map to try again.</p>}
      {chapter ? children : !error && <p role="status">Loading the experiment chapter…</p>}
    </Context.Provider>
  )
}

export function useChapter(): ChapterSnapshot {
  const chapter = useContext(Context)
  if (!chapter) throw new Error('useChapter requires a loaded ChapterProvider')
  return chapter
}
