import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Background,
  BackgroundVariant,
  ConnectionMode,
  MarkerType,
  MiniMap,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type Connection,
  type Node,
  type Viewport,
} from '@xyflow/react'
import { useTheme } from 'next-themes'
import { CircleHelp, Download, FlaskConical, History, LayoutGrid, Map as MapIcon, MoreHorizontal, Plus, Search, StickyNote, Trash2 } from 'lucide-react'

import { useApp } from '@/experiment-map/app-state'
import { LANE_LABEL_GAP, LANE_LABEL_SIZE, LANE_WIDTH, NOTE_SIZE, laneGrid, nodePositions } from '@/experiment-map/canvas/board-layout.ts'
import { useCanvas, type ApplyResult } from '@/experiment-map/canvas/client'
import { edgeId, randomStickyId, slugify, uniqueId } from '@/experiment-map/canvas/ids.ts'
import { OLD_BOARD_KEY, oldBoardToItems, oldBoardToOps } from '@/experiment-map/canvas/old-board.ts'
import { CARD_STATUSES, nodeId, type CardStatus, type Op } from '@/experiment-map/canvas/types.ts'
import { StatusIcon } from '@/experiment-map/components/experiment-meta'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Kbd } from '@/components/ui/kbd'
import { Popover, PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { ZoomSlider } from '@/experiment-map/components/zoom-slider'
import { useChapter } from '@/experiment-map/chapter/client'
import { cn } from '@/lib/utils'

import {
  CARD_SIZE,
  EXPERIMENT_SIZE,
  VIEWPORT_KEY,
  buildEdges,
  buildNodes,
  mergeEdges,
  mergeNodes,
  type BoardNode,
  type FlowEdge,
} from './board-model'
import { LabelEdge } from './label-edge'
import { CardFace, ExperimentCard, LaneLabel, StickyCard } from './nodes'

const NODE_TYPES = { lane: LaneLabel, experiment: ExperimentCard, card: CardFace, sticky: StickyCard }
const EDGE_TYPES = { labelled: LabelEdge }
const DEFAULT_EDGE_OPTIONS = { type: 'labelled' as const, markerEnd: { type: MarkerType.ArrowClosed, color: 'oklch(0.556 0 0)' } }
const START_VIEWPORT = { x: 16, y: 52, zoom: 0.7 }
const START_COLUMNS = 3.5
const START_GUTTER = 16
const NARROW_MINIMAP_BREAKPOINT = 512
const NARROW_ICON = '@max-md:w-7 @max-md:gap-0 @max-md:px-0!'

function ToolbarLabel({ children }: { children: string }) {
  return <span className="@max-md:sr-only">{children}</span>
}

function HelpTip() {
  return (
    <Tooltip>
      <TooltipTrigger render={<Button variant="outline" size="icon-sm" aria-label="How the board works" />}>
        <CircleHelp />
      </TooltipTrigger>
      <TooltipContent side="bottom" align="start" className="flex-col items-start gap-1 py-2">
        <span>Drag a card to move it.</span>
        <span>Drag from a dot to connect two cards.</span>
        <span>Double-click a line to label it.</span>
        <span className="flex items-center gap-1">
          <Kbd>Delete</Kbd> removes a note, a line or an experiment from the board.
        </span>
        <span>Ask the agent to plan, run and read experiments.</span>
      </TooltipContent>
    </Tooltip>
  )
}

function readViewport(): Viewport | null {
  try {
    const v = JSON.parse(localStorage.getItem(VIEWPORT_KEY) ?? 'null') as Partial<Viewport> | null
    if (v && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.zoom)) return v as Viewport
  } catch {
    // an unreadable saved viewport falls back to the start view
  }
  return null
}

function statusColours(): Record<CardStatus, string> {
  const css = getComputedStyle(document.documentElement)
  return Object.fromEntries(CARD_STATUSES.map((s) => [s, css.getPropertyValue(`--status-${s}`).trim() || '#a1a1aa'])) as Record<CardStatus, string>
}

function useStatusColours(): Record<CardStatus, string> {
  const [colours, setColours] = useState(statusColours)
  useEffect(() => {
    // next-themes sets the class after children render, so a class change is the signal that the variables moved
    const observer = new MutationObserver(() => setColours(statusColours()))
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
    return () => observer.disconnect()
  }, [])
  return colours
}

function AddExperiments({ hidden, onAdd }: { hidden: ReadonlySet<string>; onAdd: (ids: string[]) => void }) {
  const { experiments } = useChapter()
  const [query, setQuery] = useState('')
  const shown = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
    return experiments.filter((x) => words.every((w) => `${x.title} ${x.id}`.toLowerCase().includes(w)))
  }, [query, experiments])
  const addable = shown.filter((x) => hidden.has(x.id))

  return (
    <Popover>
      <PopoverTrigger render={<Button variant="outline" size="sm" title="Add experiments" className={NARROW_ICON} />}>
        <Plus data-icon="inline-start" />
        <ToolbarLabel>Add experiments</ToolbarLabel>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-96">
        <PopoverHeader>
          <PopoverTitle>Add experiments</PopoverTitle>
          <PopoverDescription className="tabular">
            {experiments.length - hidden.size} of {experiments.length} on the board
          </PopoverDescription>
        </PopoverHeader>
        <div className="relative">
          <Search className="pointer-events-none absolute top-2 left-2 size-4 text-muted-foreground" />
          <Input
            aria-label="Search experiments"
            placeholder="Search experiments"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="pl-8"
          />
        </div>
        <div className="max-h-72 overflow-y-auto">
          {shown.length === 0 && <p className="px-2 py-3 text-sm text-muted-foreground">No experiments match.</p>}
          {shown.map((x) => {
            const added = !hidden.has(x.id)
            return (
              <Button
                key={x.id}
                variant="ghost"
                size="sm"
                disabled={added}
                onClick={() => onAdd([x.id])}
                className="h-auto w-full justify-start gap-2 py-1.5 text-left whitespace-normal"
              >
                <StatusIcon status={x.status} />
                <span className="min-w-0 flex-1">{x.title}</span>
                {added && <span className="shrink-0 text-xs text-muted-foreground">On board</span>}
              </Button>
            )
          })}
        </div>
        <Button variant="secondary" size="sm" disabled={addable.length === 0} onClick={() => onAdd(addable.map((x) => x.id))}>
          <span className="tabular">Add all shown ({addable.length})</span>
        </Button>
      </PopoverContent>
    </Popover>
  )
}

function AddPlanned({ onCreate }: { onCreate: (input: { title: string; lane: string; question: string }) => Promise<boolean> }) {
  const { lanes } = useCanvas()
  const [open, setOpen] = useState(false)
  const [title, setTitle] = useState('')
  const [lane, setLane] = useState<string | null>(null)
  const [question, setQuestion] = useState('')
  const [busy, setBusy] = useState(false)
  const chosen = lane ?? lanes[0]?.id ?? 'other'

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!title.trim() || busy) return
    setBusy(true)
    const ok = await onCreate({ title: title.trim(), lane: chosen, question: question.trim() })
    setBusy(false)
    if (ok) {
      setOpen(false)
      setTitle('')
      setQuestion('')
    }
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<Button variant="outline" size="sm" title="Add planned experiment" className={NARROW_ICON} />}>
        <FlaskConical data-icon="inline-start" />
        <ToolbarLabel>Add planned experiment</ToolbarLabel>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80">
        <form className="flex flex-col gap-2.5" onSubmit={submit}>
          <PopoverHeader>
            <PopoverTitle>Add a planned experiment</PopoverTitle>
            <PopoverDescription>It starts as an idea. Ask the agent to turn it into a run.</PopoverDescription>
          </PopoverHeader>
          <Input aria-label="Title" placeholder="Title" required maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} />
          <Select value={chosen} onValueChange={(v) => v && setLane(v)} items={lanes.map((l) => ({ value: l.id, label: l.label }))}>
            <SelectTrigger size="sm" aria-label="Line of work" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent alignItemWithTrigger={false}>
              <SelectGroup>
                {lanes.map((l) => (
                  <SelectItem key={l.id} value={l.id}>
                    {l.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          <Textarea aria-label="Question" placeholder="Question" rows={3} value={question} onChange={(e) => setQuestion(e.target.value)} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={!title.trim() || busy}>
              Add planned experiment
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  )
}

function ClearBoardDialog({
  open,
  onOpenChange,
  onConfirm,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onConfirm: () => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>Clear the board?</DialogTitle>
          <DialogDescription>
            This removes every note and line, shows all experiments again and puts every card back in its lane. Cards stay.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            size="sm"
            onClick={() => {
              onConfirm()
              onOpenChange(false)
            }}
          >
            Clear board
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function DiscardOldBoardDialog({
  open,
  onOpenChange,
  onConfirm,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onConfirm: () => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>Discard the old board?</DialogTitle>
          <DialogDescription>This deletes the old board saved in this browser. You cannot import it afterwards.</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            size="sm"
            onClick={() => {
              onConfirm()
              onOpenChange(false)
            }}
          >
            Discard old board
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function Board() {
  const chapter = useChapter()
  const { experiments } = chapter
  const byId = useMemo(() => new Map(experiments.map((x) => [x.id, x])), [experiments])
  const { boardFocusId, clearBoardFocus, selectCard } = useApp()
  const { snapshot, lanes, apply } = useCanvas()
  const derived = useMemo(() => buildNodes(chapter, snapshot, lanes), [chapter, snapshot, lanes])
  const derivedEdges = useMemo(() => buildEdges(snapshot, derived), [snapshot, derived])
  const [nodes, setNodes, onNodesChange] = useNodesState<BoardNode>(derived)
  const [edges, setEdges, onEdgesChange] = useEdgesState<FlowEdge>(derivedEdges)
  const [ready, setReady] = useState(false)
  const [oldBoard, setOldBoard] = useState(() => localStorage.getItem(OLD_BOARD_KEY))
  const [importReport, setImportReport] = useState<{ title: string; lines: string[] } | null>(null)
  const [clearOpen, setClearOpen] = useState(false)
  const [discardOldOpen, setDiscardOldOpen] = useState(false)
  const [narrowCanvas, setNarrowCanvas] = useState(false)
  const [minimapOverride, setMinimapOverride] = useState<boolean | null>(null)
  const rf = useReactFlow<BoardNode, FlowEdge>()
  const boardRoot = useRef<HTMLDivElement>(null)
  const wrapper = useRef<HTMLDivElement>(null)
  const dragging = useRef<Set<string>>(new Set())
  const focusRequested = useRef(false)
  const [savedViewport] = useState(readViewport)
  const colours = useStatusColours()
  const { resolvedTheme } = useTheme()
  const hidden = useMemo(() => new Set(snapshot.board.hidden.filter((id) => byId.has(id))), [byId, snapshot.board.hidden])
  const showMinimap = minimapOverride ?? !narrowCanvas
  const minimapLabel = showMinimap ? 'Hide minimap' : 'Show minimap'

  useEffect(() => {
    const el = boardRoot.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const updateWidth = (width: number) => {
      if (width > 0) setNarrowCanvas(width < NARROW_MINIMAP_BREAKPOINT)
    }
    updateWidth(el.clientWidth)
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) updateWidth(entry.contentRect.width)
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    setNodes((prev) => mergeNodes(prev, derived, dragging.current))
  }, [derived, setNodes])

  useEffect(() => {
    setEdges((prev) => mergeEdges(prev, derivedEdges))
  }, [derivedEdges, setEdges])

  const centre = useCallback(
    (size: { width: number; height: number }) => {
      const box = wrapper.current?.getBoundingClientRect()
      const at = box ? rf.screenToFlowPosition({ x: box.left + box.width / 2, y: box.top + box.height / 2 }) : { x: 0, y: 0 }
      return { x: Math.round(at.x - size.width / 2), y: Math.round(at.y - size.height / 2) }
    },
    [rf],
  )

  const startView = () => {
    const box = wrapper.current?.getBoundingClientRect()
    if (!box) return
    const zoom = Math.min(1.2, Math.max(0.3, (box.width - START_GUTTER * 2) / (START_COLUMNS * LANE_WIDTH)))
    const labelTop = LANE_LABEL_SIZE.height + LANE_LABEL_GAP
    rf.setViewport({ x: START_GUTTER, y: START_GUTTER + labelTop * zoom, zoom })
  }

  const refit = () => window.requestAnimationFrame(() => rf.fitView({ duration: 300 }))

  const addNote = () => {
    const id = randomStickyId()
    const at = centre(NOTE_SIZE)
    return apply([
      { op: 'add-sticky', id, text: '', tint: 'yellow' },
      { op: 'move', node: nodeId.sticky(id), ...at },
    ])
  }

  const addPlanned = async (input: { title: string; lane: string; question: string }) => {
    const id = uniqueId(slugify(input.title), new Set(snapshot.cards.map((c) => c.id)))
    const at = centre(CARD_SIZE)
    const res = await apply([
      { op: 'add-card', card: { id, title: input.title, lane: input.lane, question: input.question } },
      { op: 'move', node: nodeId.card(id), ...at },
    ])
    return res.ok
  }

  const addExperiments = (ids: string[]) => {
    const ops: Op[] = ids.filter((id) => hidden.has(id)).map((experimentId) => ({ op: 'show-experiment', experimentId }))
    if (ops.length) void apply(ops)
  }

  const tidy = () => {
    const current = nodePositions(chapter, snapshot, lanes)
    const ops: Op[] = []
    for (const [node, p] of laneGrid(chapter, snapshot, lanes)) {
      const at = current.get(node)
      if (at && at.x === p.x && at.y === p.y) continue
      ops.push({ op: 'move', node, x: p.x, y: p.y })
    }
    if (ops.length) void apply(ops)
    refit()
  }

  const clear = () => {
    void apply([{ op: 'reset-board' }])
    refit()
  }

  const exportBoard = () => {
    const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'experiment-board.json'
    a.click()
    URL.revokeObjectURL(url)
  }

  const importOld = async () => {
    let parsed: unknown = null
    try {
      parsed = oldBoard ? JSON.parse(oldBoard) : null
    } catch {
      parsed = null
    }
    const context = {
      experimentIds: new Set(experiments.map((x) => x.id)),
      hidden: snapshot.board.hidden,
      cardIds: new Set(snapshot.cards.map((c) => c.id)),
      stickyIds: new Set(snapshot.board.stickies.map((s) => s.id)),
      edgeIds: new Set(snapshot.board.edges.map((e) => e.id)),
    }
    const ops = oldBoardToOps(parsed, context)
    const items = oldBoardToItems(parsed, context)
    if (!ops || !items) {
      setImportReport({ title: 'The old board was not imported', lines: ['The old board could not be read. It stays in this browser.'] })
      return
    }
    const finish = () => {
      localStorage.removeItem(OLD_BOARD_KEY)
      setOldBoard(null)
    }
    const whole: ApplyResult = ops.length ? await apply(ops, { quiet: true }) : { ok: true }
    if (whole.ok) {
      finish()
      setImportReport(null)
      return
    }
    if (whole.code === 'offline') {
      setImportReport({ title: 'The old board was not imported', lines: whole.errors })
      return
    }
    const refusedNodes = new Set<string>()
    const reasons: string[] = []
    let done = 0
    for (const item of items) {
      if (item.needs?.some((n) => refusedNodes.has(n))) {
        reasons.push(`Skipped a ${item.label}: one end was not imported.`)
        continue
      }
      const itemOps = [...item.add, ...item.move]
      const res: ApplyResult = itemOps.length ? await apply(itemOps, { quiet: true }) : { ok: true }
      if (res.ok) {
        done += 1
      } else if (res.code === 'offline') {
        setImportReport({ title: `Imported ${done} of ${items.length} items`, lines: [...res.errors, 'The old board stays in this browser.'] })
        return
      } else {
        if (item.node) refusedNodes.add(item.node)
        reasons.push(`Skipped ${item.label}: ${res.errors.join(' ')}`)
      }
    }
    finish()
    setImportReport({ title: `Imported ${done} of ${items.length} items`, lines: reasons })
  }

  const discardOld = () => {
    localStorage.removeItem(OLD_BOARD_KEY)
    setOldBoard(null)
    setImportReport(null)
  }

  const onConnect = useCallback(
    (c: Connection) => {
      const id = edgeId(c.source, c.sourceHandle, c.target, c.targetHandle)
      if (c.source === c.target || rf.getEdges().some((e) => e.id === id)) return
      void apply([{ op: 'add-edge', edge: { id, source: c.source, target: c.target, sourceHandle: c.sourceHandle, targetHandle: c.targetHandle, label: '' } }])
    },
    [apply, rf],
  )

  const onDelete = useCallback(
    ({ nodes: gone, edges: lines }: { nodes: Node[]; edges: { id: string; source: string; target: string }[] }) => {
      const removed = new Set(gone.map((n) => n.id))
      const ops: Op[] = [
        ...gone.flatMap((n): Op[] => {
          if (n.type === 'experiment') return [{ op: 'hide-experiment', experimentId: (n.data as { experimentId: string }).experimentId }]
          if (n.type === 'sticky') return [{ op: 'delete-sticky', id: (n.data as { stickyId: string }).stickyId }]
          return []
        }),
        ...lines.filter((e) => !removed.has(e.source) && !removed.has(e.target)).map((e): Op => ({ op: 'delete-edge', id: e.id })),
      ]
      if (ops.length) void apply(ops)
    },
    [apply],
  )

  useEffect(() => {
    if (!ready || !boardFocusId) return
    const node = nodes.find((n) => n.id === boardFocusId)
    if (!node) {
      const id = boardFocusId.startsWith('exp:') ? boardFocusId.slice(4) : null
      if (id && byId.has(id) && hidden.has(id)) {
        if (!focusRequested.current) {
          focusRequested.current = true
          void apply([{ op: 'show-experiment', experimentId: id }])
        }
        return
      }
      if (!id || !byId.has(id)) clearBoardFocus()
      return
    }
    focusRequested.current = false
    const size = node.type === 'card' ? CARD_SIZE : EXPERIMENT_SIZE
    setNodes((ns) => ns.map((n) => ({ ...n, selected: n.id === boardFocusId })))
    rf.setCenter(node.position.x + size.width / 2, node.position.y + size.height / 2, { zoom: Math.max(rf.getZoom(), 0.9), duration: 400 })
    clearBoardFocus()
  }, [byId, ready, boardFocusId, nodes, hidden, apply, rf, setNodes, clearBoardFocus])

  const cardStatus = useMemo(() => new Map(snapshot.cards.map((c) => [c.id, c.status])), [snapshot.cards])

  const nodeColour = useCallback(
    (n: Node) => {
      if (n.type === 'experiment') {
        const x = byId.get((n.data as { experimentId: string }).experimentId)
        return x ? colours[x.status] : '#a1a1aa'
      }
      if (n.type === 'card') {
        const status = cardStatus.get((n.data as { cardId: string }).cardId)
        return status ? colours[status] : '#d4d4d8'
      }
      if (n.type === 'lane') return 'transparent'
      return '#fde68a'
    },
    [byId, colours, cardStatus],
  )

  return (
    <div ref={boardRoot} className="@container absolute inset-0 flex flex-col">
      <div
        role="group"
        aria-label="Board actions"
        data-slot="board-toolbar"
        data-agent-hidden=""
        className="flex shrink-0 flex-wrap items-center gap-2 border-b bg-background px-3 py-2"
      >
        <HelpTip />
        <Button variant="outline" size="sm" title="Add note" className={NARROW_ICON} onClick={() => void addNote()}>
          <StickyNote data-icon="inline-start" />
          <ToolbarLabel>Add note</ToolbarLabel>
        </Button>
        <AddPlanned onCreate={addPlanned} />
        <AddExperiments hidden={hidden} onAdd={addExperiments} />
        <Button variant="outline" size="sm" title="Tidy by lane" className="hidden @3xl:inline-flex" onClick={tidy}>
          <LayoutGrid data-icon="inline-start" />
          <span>Tidy by lane</span>
        </Button>
        <Button variant="outline" size="sm" title="Export" className="hidden @3xl:inline-flex" onClick={exportBoard}>
          <Download data-icon="inline-start" />
          <span>Export</span>
        </Button>
        <Button variant="outline" size="sm" title="Clear board" className="hidden @3xl:inline-flex" onClick={() => setClearOpen(true)}>
          <Trash2 data-icon="inline-start" />
          <span>Clear board</span>
        </Button>
        {oldBoard && (
          <>
            <Button variant="outline" size="sm" title="Import old board" className="hidden @3xl:inline-flex" onClick={() => void importOld()}>
              <History data-icon="inline-start" />
              <span>Import old board</span>
            </Button>
            <Button variant="outline" size="sm" title="Discard old board" className="hidden @3xl:inline-flex" onClick={() => setDiscardOldOpen(true)}>
              <Trash2 data-icon="inline-start" />
              <span>Discard old board</span>
            </Button>
          </>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button variant="outline" size="icon-sm" aria-label="More board actions" title="More board actions" className="@3xl:hidden" />
            }
          >
            <MoreHorizontal />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            <DropdownMenuItem onClick={tidy}>
              <LayoutGrid />
              Tidy by lane
            </DropdownMenuItem>
            <DropdownMenuItem onClick={exportBoard}>
              <Download />
              Export
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onClick={() => setClearOpen(true)}>
              <Trash2 />
              Clear board
            </DropdownMenuItem>
            {oldBoard && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => void importOld()}>
                  <History />
                  Import old board
                </DropdownMenuItem>
                <DropdownMenuItem variant="destructive" onClick={() => setDiscardOldOpen(true)}>
                  <Trash2 />
                  Discard old board
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
        <Button
          variant="outline"
          size="sm"
          title={minimapLabel}
          aria-pressed={showMinimap}
          className="ml-auto @max-3xl:w-7 @max-3xl:gap-0 @max-3xl:px-0!"
          onClick={() => setMinimapOverride((prev) => !(prev ?? !narrowCanvas))}
        >
          <MapIcon data-icon="inline-start" />
          <span className="@max-3xl:sr-only">{minimapLabel}</span>
        </Button>
      </div>
      <div ref={wrapper} data-slot="board-canvas" className="relative min-h-0 flex-1">
        <ReactFlow<BoardNode, FlowEdge>
          nodes={nodes}
          edges={edges}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          onDelete={onDelete}
          onNodeDragStart={(_, __, dragged) => dragged.forEach((n) => dragging.current.add(n.id))}
          onNodeDragStop={(_, __, dragged) => {
            const moves: Op[] = dragged
              .filter((n) => n.type !== 'lane')
              .map((n) => ({ op: 'move', node: n.id, x: Math.round(n.position.x), y: Math.round(n.position.y) }))
            if (moves.length) void apply(moves)
            dragging.current = new Set()
          }}
          onNodeClick={(_, n) => {
            if (n.type === 'card') selectCard((n.data as { cardId: string }).cardId)
          }}
          onInit={() => {
            if (!savedViewport) startView()
            setReady(true)
          }}
          onMoveEnd={(_, viewport) => localStorage.setItem(VIEWPORT_KEY, JSON.stringify(viewport))}
          nodeTypes={NODE_TYPES}
          edgeTypes={EDGE_TYPES}
          defaultEdgeOptions={DEFAULT_EDGE_OPTIONS}
          connectionMode={ConnectionMode.Loose}
          deleteKeyCode={['Delete', 'Backspace']}
          defaultViewport={savedViewport ?? START_VIEWPORT}
          minZoom={0.05}
          maxZoom={2}
          zoomOnDoubleClick={false}
          forceColorMode={resolvedTheme === 'dark' ? 'dark' : 'light'}
          className="bg-muted/30"
        >
          <Background variant={BackgroundVariant.Dots} gap={20} size={1.2} color="var(--border)" />
          {showMinimap && (
            <MiniMap
              pannable
              zoomable
              position="bottom-right"
              nodeColor={nodeColour}
              nodeStrokeWidth={0}
              bgColor="var(--background)"
              maskColor="color-mix(in oklab, var(--muted) 70%, transparent)"
              maskStrokeColor="var(--border)"
              className={cn('overflow-hidden rounded-md border', minimapOverride === null && '@max-lg:hidden')}
            />
          )}
          <ZoomSlider position="bottom-left" />
          {importReport && (
            <Panel position="top-center" data-agent-hidden="" className="mt-2">
              <div role="alert" className="flex max-w-md flex-col gap-1 rounded-lg border bg-popover p-3 text-sm shadow-md">
                <p className="font-medium">{importReport.title}</p>
                {importReport.lines.slice(0, 6).map((e, i) => (
                  <p key={i} className="text-muted-foreground">
                    {e}
                  </p>
                ))}
                <Button variant="outline" size="sm" className="self-end" onClick={() => setImportReport(null)}>
                  Dismiss
                </Button>
              </div>
            </Panel>
          )}
        </ReactFlow>
      </div>
      <ClearBoardDialog open={clearOpen} onOpenChange={setClearOpen} onConfirm={clear} />
      {oldBoard && <DiscardOldBoardDialog open={discardOldOpen} onOpenChange={setDiscardOldOpen} onConfirm={discardOld} />}
    </div>
  )
}

export function BoardView() {
  return (
    <ReactFlowProvider>
      <Board />
    </ReactFlowProvider>
  )
}
