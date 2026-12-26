"use client";

import Link from "next/link";
import { useState } from "react";

import { CitedItem } from "@/components/bibliography/cited";
import { editorHref, type DeskUnit } from "@/components/desk/desk";
import { StateDot } from "@/components/state-dot";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { sectionState } from "@/lib/state";
import { cn } from "@/lib/utils";
import type { PlanItem, Section } from "@/lib/types";

type Filter = "all" | "todo";

function Item({ item, absFile, path }: { item: PlanItem; absFile: string; path: string }) {
  const text = item.text;
  const heading = item.kind === "note" && !item.label;
  return (
    <li className="flex gap-4 py-1" style={{ paddingLeft: `${item.depth * 1.25}rem` }}>
      <p className={cn("min-w-0 flex-1 text-sm leading-6 text-pretty", heading && "font-medium")}>
        {item.kind === "todo" && (
          <span className="mr-2 inline-flex items-center gap-1.5 text-xs font-medium text-[var(--e2-ink)]">
            <span aria-hidden className="size-1.5 rounded-full bg-[var(--e2-warn-ink)]" />
            To do
          </span>
        )}
        {item.kind === "figure" && (
          <span className="mr-2 text-xs font-medium text-[var(--e2-ink-muted)]">Figure</span>
        )}
        {item.kind === "note" && item.label && <span className="mr-1.5 font-medium">{item.label}.</span>}
        {text ? <CitedItem path={path} item={item} text={text} /> : <span className="text-[var(--e2-ink-muted)]">(empty)</span>}
        {item.kind !== "todo" && item.inlineTodos > 0 && (
          <span className="ml-2 inline-flex items-center gap-1.5 text-xs font-medium text-[var(--e2-ink)]">
            <span aria-hidden className="size-1.5 rounded-full bg-[var(--e2-warn-ink)]" />
            {item.inlineTodos === 1 ? "To do inside" : `${item.inlineTodos} to-dos inside`}
          </span>
        )}
      </p>
      <a
        href={editorHref(absFile, item.line)}
        className="shrink-0 pt-0.5 font-mono text-xs text-muted-foreground tabular hover:text-foreground"
        title={`Open line ${item.line}`}
      >
        {item.line}
      </a>
    </li>
  );
}

function visible(items: PlanItem[], filter: Filter) {
  return filter === "all" ? items : items.filter((item) => item.kind === "todo");
}

function hasVisible(section: Section, filter: Filter): boolean {
  return visible(section.items, filter).length > 0 || section.children.some((c) => hasVisible(c, filter));
}

function SectionPlan({ section, filter, absRoot }: { section: Section; filter: Filter; absRoot: string }) {
  if (!hasVisible(section, filter)) return null;
  const Heading = section.level <= 2 ? "h3" : "h4";
  return (
    <section className="mt-6">
      <Heading className="flex items-center gap-2 text-sm font-semibold">
        <StateDot state={sectionState(section.counts)} />
        <Link href={`/s/${section.id}`} className="hover:underline">
          {section.title}
        </Link>
      </Heading>
      <ul className="mt-1.5">
        {visible(section.items, filter).map((item) => (
          <Item key={item.id} item={item} absFile={`${absRoot}/${section.file}`} path={section.file} />
        ))}
      </ul>
      {section.children.map((child) => (
        <SectionPlan key={child.id} section={child} filter={filter} absRoot={absRoot} />
      ))}
    </section>
  );
}

export function PlanView({ unit }: { unit: DeskUnit }) {
  const [filter, setFilter] = useState<Filter>("all");
  const absRoot = unit.absFile.slice(0, unit.absFile.length - unit.file.length - 1);
  const own = visible(unit.items, filter);
  const nothing = unit.counts.have + unit.counts.todo + unit.counts.figure + unit.counts.note === 0;

  return (
    <div className="mt-10 border-t border-[var(--e2-hairline)] pt-6">
      <div className="flex items-center justify-between gap-4">
        <h2 className="font-sans text-sm font-semibold tracking-tight text-[var(--e2-ink)]">Plan</h2>
        {!nothing && (
          <ToggleGroup
            aria-label="Plan items"
            size="sm"
            variant="outline"
            deselectable={false}
            value={[filter]}
            onValueChange={(value: string[]) => value[0] && setFilter(value[0] as Filter)}
          >
            <ToggleGroupItem value="all">All</ToggleGroupItem>
            <ToggleGroupItem value="todo" disabled={unit.counts.todo === 0}>
              To do <span className="tabular text-muted-foreground">{unit.counts.todo}</span>
            </ToggleGroupItem>
          </ToggleGroup>
        )}
      </div>
      {nothing && <p className="mt-3 text-sm text-muted-foreground">This part has no plan items.</p>}
      {own.length > 0 && (
        <ul className="mt-3">
          {own.map((item) => (
            <Item key={item.id} item={item} absFile={unit.absFile} path={unit.file} />
          ))}
        </ul>
      )}
      {unit.children.map((child) => (
        <SectionPlan key={child.id} section={child} filter={filter} absRoot={absRoot} />
      ))}
    </div>
  );
}
