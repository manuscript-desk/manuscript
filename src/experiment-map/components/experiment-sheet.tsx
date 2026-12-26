import { useChapter } from '@/experiment-map/chapter/client'
import { ChevronLeft, ChevronRight, LayoutDashboard } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'

import { useApp } from '@/experiment-map/app-state'
import { TodoItem, TodoText } from '@/experiment-map/components/gaps-panel'
import { Slot, StatusBadge, Meta, formatSpan, laneLabel } from '@/experiment-map/components/experiment-meta'
import { PdfFigureImage } from '@/components/figures/pdf-figure-image'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { MISSING, STATUS, eraOf } from '@/experiment-map/domain/experiments.ts'
import { cn } from '@/lib/utils'
import { figureHref, figurePreviewHref, previewKindForPath } from '@/lib/figures/names'

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold">{title}</h3>
      {children}
    </section>
  )
}

function Text({ value }: { value: string }) {
  return value ? <p className="text-sm leading-relaxed break-words whitespace-pre-line"><TodoText text={value} /></p> : <p className="text-sm text-muted-foreground">Not recorded.</p>
}

function FigureImage({ src, alt }: { src: string; alt: string }) {
  const [failed, setFailed] = useState(false)
  if (failed) return <span className="grid size-full place-items-center bg-muted px-3 text-center text-xs text-muted-foreground">Image unavailable</span>
  return (
    // eslint-disable-next-line @next/next/no-img-element -- figures are plain files served from /figures
    <img src={src} alt={alt} loading="lazy" decoding="async" className="size-full object-contain" onError={() => setFailed(true)} />
  )
}

function rerunWithoutGaps(rerun: string, gaps: string[]) {
  let out = rerun
  for (const g of gaps) {
    const sentence = g.replace(/^Rerun notes:\s*/, '').trim()
    if (sentence.length > 'To do:'.length) out = out.replace(sentence, '')
  }
  return /\w/.test(out) ? out.trim() : ''
}

export function ExperimentSheet() {
  const { experiments, lanes, eras, source } = useChapter()
  const order = useMemo(() => new Map(experiments.map((x, i) => [x.id, i])), [experiments])
  const { selected, select, visible, showGaps, showOnBoard } = useApp()

  const at = selected ? order.get(selected.id) ?? -1 : -1
  const previous = visible.findLast((x) => (order.get(x.id) ?? 0) < at) ?? null
  const next = selected ? (visible.find((x) => (order.get(x.id) ?? 0) > at) ?? null) : null

  useEffect(() => {
    if (!selected) return
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
      if (e.key === 'ArrowLeft' && previous) select(previous.id)
      else if (e.key === 'ArrowRight' && next) select(next.id)
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selected, previous, next, select])

  const era = selected ? eraOf(selected, eras) : undefined
  const rerun = selected ? rerunWithoutGaps(selected.rerun, selected.gaps) : ''

  return (
    <Sheet modal={false} open={selected !== null} onOpenChange={(open) => !open && select(null)}>
      <SheetContent
        side="right"
        className="gap-0 data-[side=right]:w-[36rem] data-[side=right]:sm:max-w-[36rem] max-w-full"
      >
        {selected && (
          <>
            <SheetHeader className="gap-2 border-b pr-12">
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge status={selected.status} />
                {selected.doNotCite && <Badge variant="outline">Do not cite</Badge>}
              </div>
              <SheetTitle className="text-lg leading-snug">{selected.title}</SheetTitle>
              <SheetDescription className="flex flex-col gap-0.5">
                <span>
                  <span className="tabular">{formatSpan(selected)}</span>
                  {selected.when && selected.when !== formatSpan(selected) && <> · {selected.when}</>}
                </span>
                <span>
                  {laneLabel(selected.lane, lanes)}
                  {era && <> · {era.title}</>}
                </span>
              </SheetDescription>
            </SheetHeader>

            <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4">
              <Section title="Question">
                <Text value={selected.question} />
              </Section>
              <Section title="What was done">
                <Text value={selected.setup} />
              </Section>
              <Section title="What happened">
                <Text value={selected.result} />
                <p className="text-xs text-muted-foreground">
                  Numbers come from repository notes and were not re-measured (chapter 1 note).
                </p>
              </Section>
              <Section title="What we learned">
                <Text value={selected.verdict} />
                <p className="text-xs text-muted-foreground">
                  {STATUS[selected.status].label}: {STATUS[selected.status].meaning}
                </p>
              </Section>
              <Section title="Not learned yet, and gaps">
                {selected.gaps.length === 0 && selected.missing.length === 0 ? (
                  <p className="text-sm text-muted-foreground">Nothing listed in the chapter.</p>
                ) : (
                  <>
                    {selected.gaps.length > 0 && (
                      <ul className="flex flex-col gap-2.5 text-sm leading-relaxed">
                        {selected.gaps.map((g, i) => (
                          <li key={i}>
                            <TodoItem text={g} />
                          </li>
                        ))}
                      </ul>
                    )}
                    {selected.missing.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {selected.missing.map((m) => (
                          <Badge key={m} variant="outline">
                            {MISSING[m]}
                          </Badge>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </Section>
              {rerun && (
                <Section title="Rerun notes">
                  <Text value={rerun} />
                </Section>
              )}
              <Section title="Who, data and model">
                <dl className="flex flex-col gap-1.5">
                  <Meta label="Who">
                    <Slot label="Who" values={selected.people} showGaps={showGaps} className="text-sm" />
                  </Meta>
                  <Meta label="Datasets">
                    <Slot label="Datasets" values={selected.datasets} showGaps={showGaps} className="text-sm" />
                  </Meta>
                  <Meta label="Models">
                    <Slot label="Models" values={selected.models} showGaps={showGaps} className="text-sm" />
                  </Meta>
                </dl>
              </Section>
              <Section title="Figures">
                {selected.figures.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No figure in the chapter.</p>
                ) : (
                  <div className="flex flex-col gap-4">
                    {selected.figures.map((f) => {
                      const href = figureHref(f.src)
                      const pdf = previewKindForPath(f.src) === 'pdf'
                      return (
                        <figure key={f.src} className="flex flex-col gap-1.5">
                          <a
                            href={href}
                            aria-label={f.caption}
                            target="_blank"
                            rel="noreferrer"
                            className="block rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                          >
                            <span className={cn('block aspect-[4/3] w-full overflow-hidden rounded-md border', pdf ? 'bg-white' : 'bg-background')}>
                              {pdf ? (
                                <PdfFigureImage
                                  src={figurePreviewHref(f.src)}
                                  alt={f.caption}
                                  className="size-full object-contain"
                                  fallback={<span className="grid size-full place-items-center bg-muted px-3 text-center text-xs text-muted-foreground">PDF</span>}
                                />
                              ) : (
                                <FigureImage src={href} alt={f.caption} />
                              )}
                            </span>
                          </a>
                          <figcaption className="text-xs break-words text-muted-foreground">{f.caption}</figcaption>
                        </figure>
                      )
                    })}
                  </div>
                )}
              </Section>
            </div>

            <SheetFooter className="mt-0 flex-row flex-wrap items-center gap-2 border-t">
              <Button variant="outline" size="sm" onClick={() => showOnBoard(selected.id)}>
                <LayoutDashboard data-icon="inline-start" />
                Show on board
              </Button>
              <div className="ml-auto flex items-center gap-1">
                <Button variant="ghost" size="sm" disabled={!previous} onClick={() => previous && select(previous.id)}>
                  <ChevronLeft data-icon="inline-start" />
                  Previous
                </Button>
                <Button variant="ghost" size="sm" disabled={!next} onClick={() => next && select(next.id)}>
                  Next
                  <ChevronRight data-icon="inline-end" />
                </Button>
              </div>
              <code className="basis-full font-mono text-xs text-muted-foreground">
                {source.split('/').pop()}, line <span className="tabular">{selected.line}</span>
              </code>
            </SheetFooter>
          </>
        )}
      </SheetContent>
    </Sheet>
  )
}
