'use client'

import '@xyflow/react/dist/style.css'

import dynamic from 'next/dynamic'
import { useEffect } from 'react'

import { Skeleton } from '@/components/ui/skeleton'
import { setBoardToken } from '@/experiment-map/canvas/live.ts'
import { connectPage } from '@/experiment-map/canvas/page-bridge.ts'

function MapSkeleton() {
  return (
    <div role="status" aria-label="Loading the Experiment Map" className="flex min-h-0 flex-1 flex-col bg-background">
      <div className="flex min-h-14 shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b px-4 py-2">
        <div className="flex flex-col gap-1.5">
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-3 w-48" />
        </div>
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-8 min-w-28 flex-1" />
      </div>
      <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-1.5 border-b px-4 py-1.5">
        {Array.from({ length: 6 }, (_, i) => (
          <Skeleton key={i} className="h-7 w-16" />
        ))}
      </div>
      <div className="relative min-h-0 flex-1">
        <Skeleton className="absolute inset-4 rounded-lg" />
      </div>
    </div>
  )
}

const App = dynamic(() => import('@/experiment-map/App'), { ssr: false, loading: () => <MapSkeleton /> })

export function ExperimentMap({ token }: { token: string }) {
  useEffect(() => {
    setBoardToken(token)
    return connectPage()
  }, [token])
  return <App />
}
