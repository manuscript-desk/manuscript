import { useChapter } from '@/experiment-map/chapter/client'
import { Boxes, CircleDashed, Database, ListTodo, Search, UserRound, X } from "lucide-react";
import { useState, type ReactNode } from "react";

import { isFiltered, useApp, type Density, type Filters } from "@/experiment-map/app-state";
import { useCanvas } from "@/experiment-map/canvas/client";
import { CARD_STATUSES, type CardStatus } from "@/experiment-map/canvas/types.ts";
import { GapsPanel, missingCounts } from "@/experiment-map/components/gaps-panel";
import { StatusIcon } from "@/experiment-map/components/experiment-meta";
import { ChipGroup, ChipToggle, JoinedChipGroup, ListFilter, SdkButton, SdkInput } from "@/experiment-map/components/sdk-controls";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { CARD_STATUS_TEXT } from "@/experiment-map/domain/card-status.ts";
import {
  MISSING,
  type Missing,
} from "@/experiment-map/domain/experiments.ts";

type ListKey = "datasets" | "models" | "people";

const splitValues = (text: string) => text.split(",").map((v) => v.trim()).filter(Boolean);

function withCardValues(base: string[], values: string[]): string[] {
  return [...new Set([...base, ...values])].sort((a, b) => a.localeCompare(b));
}

const MISSING_KEYS = Object.keys(MISSING) as Missing[];

export function HeaderControls() {
  const { datasets, models, people } = useChapter();
  const { view, filters, setFilters, density, setDensity, showGaps, setShowGaps } = useApp();
  const { snapshot } = useCanvas();
  const lists: { key: ListKey; label: string; icon: ReactNode; options: string[] }[] = [
    { key: "datasets", label: "Dataset", icon: <Database />, options: withCardValues(datasets, snapshot.cards.flatMap((c) => splitValues(c.dataset))) },
    { key: "models", label: "Model", icon: <Boxes />, options: withCardValues(models, snapshot.cards.flatMap((c) => splitValues(c.model))) },
    { key: "people", label: "Who ran it", icon: <UserRound />, options: people },
  ];

  return (
    <div className="flex w-full min-w-0 flex-wrap items-center gap-2 @[90rem]:ml-auto @[90rem]:w-auto @[90rem]:flex-nowrap">
      <div className="relative min-w-28 flex-1 @[90rem]:w-56 @[90rem]:flex-none">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <SdkInput
          type="search"
          aria-label="Search"
          placeholder="Search experiments"
          value={filters.query}
          onValueChange={(query) => setFilters({ query })}
          className="pl-8"
        />
      </div>

      {lists.map((g) => (
        <ListFilter
          key={g.key}
          label={g.label}
          icon={g.icon}
          options={g.options}
          value={filters[g.key]}
          onValueChange={(value) => setFilters({ [g.key]: value } as Partial<Filters>)}
        />
      ))}

      {view === "timeline" && (
        <JoinedChipGroup
          aria-label="Density"
          className="hidden @3xl:flex"
          deselectable={false}
          value={[density]}
          onValueChange={(v) => v[0] && setDensity(v[0] as Density)}
        >
          <ChipToggle value="compact">Compact</ChipToggle>
          <ChipToggle value="detailed">Detailed</ChipToggle>
        </JoinedChipGroup>
      )}

      <Tooltip>
        <TooltipTrigger
          render={
            <ChipToggle
              pressed={showGaps}
              onPressedChange={setShowGaps}
              aria-label="Show gaps"
            />
          }
        >
          <CircleDashed className="@3xl:hidden" />
          <span className="@3xl:hidden">Gaps</span>
          <span className="@max-3xl:hidden">Show gaps</span>
        </TooltipTrigger>
        <TooltipContent className="@3xl:hidden">Show gaps</TooltipContent>
      </Tooltip>
    </div>
  );
}

export function FilterRow() {
  const { filters, setFilters, clearFilters, visible, visibleCards, total, showGaps } = useApp();
  const { snapshot } = useCanvas();
  const { experiments } = useChapter();
  const counts = missingCounts(experiments);
  const statusCounts = experiments.reduce<Partial<Record<CardStatus, number>>>((out, x) => {
    out[x.status] = (out[x.status] ?? 0) + 1;
    return out;
  }, {});
  for (const c of snapshot.cards) statusCounts[c.status] = (statusCounts[c.status] ?? 0) + 1;
  const [gapsOpen, setGapsOpen] = useState(false);
  const filtered = isFiltered(filters);

  return (
    <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b px-4 py-1.5">
      <div className="max-w-full @max-3xl:basis-full">
        <ChipGroup
          multiple
          aria-label="Status"
          className="max-w-full flex-wrap gap-1.5"
          value={filters.statuses}
          onValueChange={(v) => setFilters({ statuses: v as CardStatus[] })}
        >
          {CARD_STATUSES.map((s) => (
            <Tooltip key={s}>
              <TooltipTrigger
                render={<ChipToggle value={s} size="sm" className="@max-3xl:px-2" />}
              >
                <span aria-hidden="true" className="contents">
                  <StatusIcon status={s} />
                </span>
                <span className="sr-only @3xl:not-sr-only">{CARD_STATUS_TEXT[s].label}</span>
                <span className="tabular text-muted-foreground">
                  {statusCounts[s] ?? 0}
                </span>
              </TooltipTrigger>
              <TooltipContent className="@3xl:hidden">
                {CARD_STATUS_TEXT[s].label}
              </TooltipContent>
            </Tooltip>
          ))}
        </ChipGroup>
      </div>

      {(showGaps || filters.missing.length > 0) && (
        <div className="flex max-w-full flex-wrap items-center gap-x-3 gap-y-1.5 @max-3xl:basis-full">
          <Separator orientation="vertical" className="h-5 @max-3xl:hidden" />
          <span className="text-sm whitespace-nowrap text-muted-foreground">
            Missing
          </span>
          <ChipGroup
            multiple
            aria-label="Missing"
            className="max-w-full flex-wrap gap-1.5"
            value={filters.missing}
            onValueChange={(v) => setFilters({ missing: v as Missing[] })}
          >
            {MISSING_KEYS.map((m) => (
              <ChipToggle key={m} value={m} size="sm">
                {MISSING[m]}
                <span className="tabular text-muted-foreground">
                  {counts[m]}
                </span>
              </ChipToggle>
            ))}
          </ChipGroup>
          <Button
            variant="outline"
            size="sm"
            className="shrink-0"
            onClick={() => setGapsOpen(true)}
          >
            <ListTodo data-icon="inline-start" />
            To-do list
          </Button>
        </div>
      )}

      <div className="ml-auto flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className="text-sm text-muted-foreground">
          Showing <span className="tabular">{visible.length + visibleCards.length}</span> of{" "}
          <span className="tabular">{total}</span>
        </span>
        {filtered && (
          <SdkButton variant="ghost" size="sm" onClick={clearFilters}>
            <X data-icon="inline-start" />
            Clear filters
          </SdkButton>
        )}
      </div>

      <GapsPanel open={gapsOpen} onOpenChange={setGapsOpen} />
    </div>
  );
}
