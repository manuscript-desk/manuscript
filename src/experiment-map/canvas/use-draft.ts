import { useCallback, useEffect, useRef, useState } from 'react'

export function useDraft(value: string, commit: (next: string) => unknown, delay = 400) {
  const [draft, setDraft] = useState<string | null>(null)
  const timer = useRef<number | undefined>(undefined)
  const latest = useRef({ draft, commit })
  useEffect(() => {
    latest.current = { draft, commit }
  })

  const flush = useCallback(() => {
    window.clearTimeout(timer.current)
    timer.current = undefined
    const sent = latest.current.draft
    if (sent === null) return
    void Promise.resolve(latest.current.commit(sent)).then((result) => {
      const refused = !!result && typeof result === 'object' && 'ok' in result && result.ok === false
      if (!refused && latest.current.draft === sent) setDraft(null)
    })
  }, [])

  const change = useCallback(
    (next: string) => {
      setDraft(next)
      latest.current = { draft: next, commit: latest.current.commit }
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(flush, delay)
    },
    [delay, flush],
  )

  useEffect(() => () => flush(), [flush])

  return { value: draft ?? value, change, flush }
}
