import { useRef, useState } from 'react'
import { BaseEdge, EdgeLabelRenderer, getSmoothStepPath, type EdgeProps } from '@xyflow/react'

import { useCanvas } from '@/experiment-map/canvas/client'
import { Input } from '@/components/ui/input'

import type { FlowEdge } from './board-model'

export function LabelEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  markerEnd,
  style,
  selected,
  data,
}: EdgeProps<FlowEdge>) {
  const { apply } = useCanvas()
  const [editing, setEditing] = useState(false)
  const done = useRef(false)
  const label = data?.label ?? ''
  const [path, labelX, labelY] = getSmoothStepPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition })

  const start = () => {
    done.current = false
    setEditing(true)
  }
  const finish = (value: string | null) => {
    if (done.current) return
    done.current = true
    if (value !== null && value.trim() !== label) void apply([{ op: 'label-edge', id, label: value.trim() }])
    setEditing(false)
  }

  return (
    <g onDoubleClick={start}>
      <BaseEdge
        path={path}
        markerEnd={markerEnd}
        interactionWidth={24}
        style={{ stroke: selected ? 'oklch(0.205 0 0)' : 'oklch(0.556 0 0)', strokeWidth: 1.5, ...style }}
      />
      {(editing || label) && (
        <EdgeLabelRenderer>
          <div
            className="nodrag nopan absolute"
            data-agent-hidden=""
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`, pointerEvents: 'all' }}
            onDoubleClick={start}
          >
            {editing ? (
              <Input
                autoFocus
                aria-label="Line label"
                defaultValue={label}
                maxLength={40}
                className="h-7 w-36 bg-background text-xs md:text-xs"
                onFocus={(e) => e.currentTarget.select()}
                onBlur={(e) => finish(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') finish(e.currentTarget.value)
                  if (e.key === 'Escape') finish(null)
                }}
              />
            ) : (
              <span className="block max-w-40 truncate rounded-md border bg-background px-1.5 py-0.5 text-xs text-foreground shadow-xs">
                {label}
              </span>
            )}
          </div>
        </EdgeLabelRenderer>
      )}
    </g>
  )
}
