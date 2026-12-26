import { PlugZap, TriangleAlert } from 'lucide-react'
import type { ReactNode } from 'react'

import { useCanvas } from '@/experiment-map/canvas/client'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'

export function CanvasGate({ children }: { children: ReactNode }) {
  const { status, offline, unreadable } = useCanvas()
  if (status === 'ready') {
    return (
      <>
        {children}
        {offline && (
          <div
            role="status"
            className="pointer-events-none absolute inset-x-0 bottom-3 z-50 flex justify-center px-4"
          >
            <p className="flex items-center gap-2 rounded-md border bg-popover px-3 py-1.5 text-sm text-muted-foreground shadow-md">
              <PlugZap className="size-4" />
              The server stopped. The board is read-only until it is back.
            </p>
          </div>
        )}
      </>
    )
  }
  return (
    <div className="absolute inset-0 flex items-center justify-center p-6">
      <Empty className="max-w-sm flex-none border">
        <EmptyHeader>
          <EmptyMedia variant="icon">{status === 'unreadable' ? <TriangleAlert /> : <PlugZap />}</EmptyMedia>
          {status === 'loading' ? (
            <EmptyTitle>Loading the board</EmptyTitle>
          ) : status === 'unreadable' ? (
            <>
              <EmptyTitle>The board files could not be read</EmptyTitle>
              <EmptyDescription>
                {(unreadable ?? []).slice(0, 4).map((e, i) => (
                  <span key={i} className="block">
                    {e}
                  </span>
                ))}
                <span className="mt-2 block">Fix the files. This page tries again every few seconds.</span>
              </EmptyDescription>
            </>
          ) : (
            <>
              <EmptyTitle>The board cannot reach the server</EmptyTitle>
              <EmptyDescription>
                Start Manuscript from the <code className="font-mono">manuscript</code> folder with <code className="font-mono">npm run dev</code>. This page tries again every few seconds.
              </EmptyDescription>
            </>
          )}
        </EmptyHeader>
      </Empty>
    </div>
  )
}
