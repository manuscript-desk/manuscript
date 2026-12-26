"use client";

import { useRouter } from "next/navigation";
import { SearchIcon } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Kbd } from "@/components/ui/kbd";
import { filterSectionIndex, type HeadingChoice } from "@/lib/thesis/headings";
import { StateDot } from "@/components/state-dot";
import { cn } from "@/lib/utils";
import type { OutlineChapter } from "@/lib/state";

interface SectionSearchContextValue {
  openSearch: (invoker?: HTMLElement | null) => void;
  hasChapters: boolean;
}

const SectionSearchContext = createContext<SectionSearchContextValue | null>(null);

export function useOptionalSectionSearch() {
  return useContext(SectionSearchContext);
}

export function SectionSearchButton({ onOpen }: { onOpen: (invoker?: HTMLElement | null) => void }) {
  return (
    <Button
      variant="outline"
      size="sm"
      className="shrink-0 gap-2 text-muted-foreground"
      aria-label="Go to section"
      aria-keyshortcuts="Meta+K"
      onClick={(event) => onOpen(event.currentTarget)}
    >
      <SearchIcon />
      <span className="hidden @md:inline">Go to section</span>
      <Kbd className="hidden text-foreground/80 @md:inline-flex">⌘K</Kbd>
    </Button>
  );
}

export function SectionSearchProvider({ chapters, children }: { chapters: OutlineChapter[]; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const openRef = useRef(false);
  const invokerRef = useRef<HTMLElement | null>(null);
  const navigatingRef = useRef(false);
  const router = useRouter();
  const [query, setQuery] = useState("");

  const index = useMemo(() => chapters.flatMap((chapter): HeadingChoice[] => {
    const parents = [{ depth: 0, title: chapter.title }];
    return [{ id: chapter.id, title: chapter.title, label: chapter.label ?? null, depth: 0, trail: [] },
      ...chapter.sections.map((section) => {
        while ((parents.at(-1)?.depth ?? -1) >= section.level) parents.pop();
        const choice = { id: section.id, title: section.title, label: section.label ?? null, depth: section.level as HeadingChoice["depth"], trail: parents.map(({ title }) => title) };
        parents.push({ depth: section.level, title: section.title });
        return choice;
      })];
  }), [chapters]);
  const found = new Set(filterSectionIndex(index, query).map((choice) => choice.id));

  const openSearch = useCallback((invoker?: HTMLElement | null) => {
    invokerRef.current = invoker ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    navigatingRef.current = false;
    setQuery("");
    openRef.current = true;
    setOpen(true);
  }, []);

  const handleOpenChange = useCallback((next: boolean) => {
    openRef.current = next;
    setOpen(next);
    if (!next && !navigatingRef.current) {
      const target = invokerRef.current;
      if (target?.isConnected) {
        queueMicrotask(() => target.focus());
      }
    }
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey) && !event.altKey) {
        event.preventDefault();
        if (openRef.current) {
          handleOpenChange(false);
        } else {
          openSearch();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openSearch, handleOpenChange]);

  const go = (id: string) => {
    navigatingRef.current = true;
    openRef.current = false;
    setOpen(false);
    router.push(`/s/${id}`);
  };

  const contextValue = useMemo(
    () => ({ openSearch, hasChapters: chapters.length > 0 }),
    [openSearch, chapters.length],
  );

  return (
    <SectionSearchContext value={contextValue}>
      {children}
      <CommandDialog
        open={open}
        onOpenChange={handleOpenChange}
        title="Go to section"
        description="Type part of a chapter or section title."
      >
        <Command shouldFilter={false}>
          <CommandInput value={query} onValueChange={setQuery} placeholder="Section title" aria-label="Section title" />
          <CommandList>
            <CommandEmpty>No section has that title.</CommandEmpty>
            {chapters.filter((chapter) => found.has(chapter.id) || chapter.sections.some((s) => found.has(s.id))).map((chapter) => (
              <CommandGroup key={chapter.id} heading={chapter.title}>
                {found.has(chapter.id) && <CommandItem value={`${chapter.title} ${chapter.id}`} onSelect={() => go(chapter.id)}>
                  <StateDot state={chapter.state} />
                  <span>{chapter.title}</span>
                </CommandItem>}
                {chapter.sections.filter((s) => found.has(s.id)).map((section) => (
                  <CommandItem
                    key={section.id}
                    value={`${chapter.title} ${section.title} ${section.id}`}
                    onSelect={() => go(section.id)}
                    className={cn("[&>svg:last-child]:hidden", section.level === 3 ? "pl-11" : section.level === 2 && "pl-7")}
                  >
                    <StateDot state={section.state} />
                    <span className="flex-1 truncate">{section.title}</span>
                    {section.todo > 0 && (
                      <span className="shrink-0 text-xs whitespace-nowrap text-muted-foreground tabular">
                        {section.todo} to do
                      </span>
                    )}
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
      </CommandDialog>
    </SectionSearchContext>
  );
}

export function SectionSearch({ chapters }: { chapters: OutlineChapter[] }) {
  const existing = useContext(SectionSearchContext);
  if (existing) {
    return <SectionSearchButton onOpen={existing.openSearch} />;
  }
  return (
    <SectionSearchProvider chapters={chapters}>
      <LocalSectionSearchButton />
    </SectionSearchProvider>
  );
}

function LocalSectionSearchButton() {
  const search = useContext(SectionSearchContext);
  if (!search) return null;
  return <SectionSearchButton onOpen={search.openSearch} />;
}
