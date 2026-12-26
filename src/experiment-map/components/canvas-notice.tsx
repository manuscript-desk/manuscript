import { X } from 'lucide-react'

import { useCanvas } from '@/experiment-map/canvas/client'
import { Button } from '@/components/ui/button'

export function CanvasNotice() {
  const { notice, dismissNotice } = useCanvas()
  if (!notice) return null
  return (
    <div
      role="alert"
      className="absolute bottom-4 left-1/2 z-60 flex w-[min(36rem,calc(100%-2rem))] -translate-x-1/2 items-start gap-2 rounded-lg border bg-popover p-3 text-sm shadow-md"
    >
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="font-medium">The change was not saved</p>
        {notice.slice(0, 4).map((e, i) => (
          <p key={i} className="text-muted-foreground">
            {e}
          </p>
        ))}
        {notice.length > 4 && <p className="tabular text-muted-foreground">and {notice.length - 4} more</p>}
      </div>
      <Button variant="ghost" size="icon-xs" aria-label="Dismiss" onClick={dismissNotice}>
        <X />
      </Button>
    </div>
  )
}
