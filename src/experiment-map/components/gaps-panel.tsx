import { useChapter } from '@/experiment-map/chapter/client'
import { Fragment } from 'react'

import { useApp } from '@/experiment-map/app-state'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { MISSING, type Experiment, type Missing } from '@/experiment-map/domain/experiments.ts'

const MISSING_KEYS = Object.keys(MISSING) as Missing[]

export function missingCounts(experiments: readonly Experiment[]): Record<Missing, number> {
  const out = Object.fromEntries(MISSING_KEYS.map((k) => [k, 0])) as Record<Missing, number>
  for (const x of experiments) for (const m of x.missing) out[m]++
  return out
}

export function TodoText({ text }: { text: string }) {
  return text.split('To do:').map((part, i) => (
    <Fragment key={i}>
      {i > 0 && <b className="mr-0.5 text-xs font-semibold">To do:</b>}
      {part}
    </Fragment>
  ))
}

const depth = (s: string) => (s.match(/\(/g)?.length ?? 0) - (s.match(/\)/g)?.length ?? 0)

function splitTodo(text: string): { context: string; actions: string[] } | null {
  const parts = text.replace(/^Rerun notes:\s*/, '').split('To do:')
  if (parts.length < 2) return null
  let context = parts[0].replace(/[\s,;:]+((and|so)\s*)?$/, '').trim()
  const actions = parts
    .slice(1)
    .map((a) => a.trim().replace(/[\s,;]+(and|so)?$/, ''))
    .filter(Boolean)
    .map((a) => (depth(a) < 0 ? a.replace(/\)(?=\.?$)/, '') : a))
    .map((a) => a.charAt(0).toUpperCase() + a.slice(1))
  if (depth(context) > 0) context += ')'
  if (context && !/[.!?]\)?$/.test(context)) context += '.'
  return actions.length ? { context, actions } : null
}

export function TodoItem({ text }: { text: string }) {
  const todo = splitTodo(text)
  if (!todo) return <span>{text}</span>
  return (
    <span className="flex flex-col gap-1.5">
      {todo.actions.map((action, i) => (
        <span key={i} className="flex items-baseline gap-2">
          <Badge variant="secondary" className="shrink-0 translate-y-px">To do</Badge>
          <span>{action}</span>
        </span>
      ))}
      {todo.context && <span className="text-xs text-muted-foreground italic">{todo.context}</span>}
    </span>
  )
}

export function GapsPanel({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { experiments, eras, lanes } = useChapter()
  const counts = missingCounts(experiments)
  const todoByLane = lanes.map((lane) => ({
    lane,
    items: experiments.filter((x) => x.lane === lane.id).flatMap((x) => x.gaps.map((text) => ({ id: x.id, title: x.title, text }))),
  })).filter((g) => g.items.length > 0)

  const eraGaps = eras.flatMap((era) => era.notes.filter((n) => n.kind === 'Gap').map((n) => ({ era, note: n })))
  const { filters, setFilters, select } = useApp()

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="left" className="gap-0 data-[side=left]:w-[30rem] data-[side=left]:sm:max-w-[30rem] max-w-full">
        <SheetHeader className="border-b pr-12">
          <SheetTitle className="text-lg">Gaps</SheetTitle>
          <SheetDescription>What the chapter says is still missing.</SheetDescription>
        </SheetHeader>
        <ScrollArea className="min-h-0 flex-1">
          <div className="flex flex-col gap-6 p-4">
            <section className="flex flex-col gap-2">
              <h3 className="text-sm font-semibold">Missing fields</h3>
              <ul className="flex flex-col gap-1">
                {MISSING_KEYS.map((m) => (
                  <li key={m}>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="w-full justify-between"
                      aria-pressed={filters.missing.includes(m)}
                      onClick={() => {
                        const on = filters.missing.includes(m)
                        setFilters({ missing: on ? filters.missing.filter((k) => k !== m) : [...filters.missing, m] })
                        if (!on) onOpenChange(false)
                      }}
                    >
                      {MISSING[m]}
                      <span className="tabular text-muted-foreground">{counts[m]}</span>
                    </Button>
                  </li>
                ))}
              </ul>
            </section>

            <section className="flex flex-col gap-4">
              <h3 className="text-sm font-semibold">To-do items</h3>
              {todoByLane.map(({ lane, items }) => (
                <div key={lane.id} className="flex flex-col gap-1">
                  <h4 className="text-xs font-medium text-muted-foreground">{lane.label}</h4>
                  <ul className="flex flex-col gap-2">
                    {items.map((item, i) => (
                      <li key={`${item.id}-${i}`}>
                        <button
                          type="button"
                          onClick={() => {
                            onOpenChange(false)
                            select(item.id)
                          }}
                          className="flex w-full flex-col gap-1 rounded-md px-2 py-2 text-left text-sm outline-none transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
                        >
                          <TodoItem text={item.text} />
                          <span className="text-xs font-medium text-foreground/80">{item.title}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </section>

            {eraGaps.length > 0 && (
              <section className="flex flex-col gap-2">
                <h3 className="text-sm font-semibold">Notes on eras</h3>
                <ul className="flex flex-col gap-2">
                  {eraGaps.map(({ era, note }) => (
                    <li key={`${era.id}-${note.line}`} className="flex flex-col gap-0.5 px-2 text-sm">
                      <span>{note.text}</span>
                      <span className="text-xs text-muted-foreground">
                        {era.title}, line <span className="tabular">{note.line}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        </ScrollArea>
      </SheetContent>
    </Sheet>
  )
}
