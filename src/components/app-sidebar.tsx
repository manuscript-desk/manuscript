"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { ChevronRightIcon, FlaskConicalIcon, MapIcon, PaletteIcon } from "lucide-react";

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarRail,
} from "@/components/ui/sidebar";
import { BackupEntry } from "@/components/backup/backup-entry";
import { HistoryEntry } from "@/components/history/history-entry";
import { McpEntry } from "@/components/mcp/mcp-entry";
import { OxfordSessionEntry } from "@/components/research/oxford-session-entry";
import { StateDot } from "@/components/state-dot";
import { WorkspaceEntry } from "@/components/workspace/workspace-entry";
import type { OutlineChapter } from "@/lib/state";

function chapterOf(chapters: OutlineChapter[], id: string | null): string | null {
  if (id === null) return null;
  const owner = chapters.find(
    (chapter) => chapter.id === id || id.startsWith(`${chapter.id}/`) || chapter.sections.some((s) => s.id === id),
  );
  return owner?.id ?? null;
}

export function AppSidebar({ chapters, title }: { chapters: OutlineChapter[]; title: string }) {
  const pathname = usePathname();
  const current = pathname.startsWith("/s/") ? decodeURIComponent(pathname.slice(3)) : null;
  const currentChapter = chapterOf(chapters, current);
  const [toggled, setToggled] = useState<Readonly<Record<string, boolean>>>({});

  return (
    <Sidebar collapsible="offcanvas">
      <SidebarHeader className="border-b border-[var(--e2-hairline)] pb-2.5">
        <div className="px-2 pt-1.5">
          <p className="font-sans text-sm font-bold tracking-tight text-[var(--e2-ink)]">Manuscript</p>
          <p className="min-w-0 truncate text-xs text-[var(--e2-ink-muted)]" title={title}>
            {title}
          </p>
        </div>
        <WorkspaceEntry />
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton isActive={pathname === "/"} render={<Link href="/" />}>
                <MapIcon />
                <span>Map</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
            <SidebarMenuItem>
              <SidebarMenuButton isActive={pathname === "/experiments"} render={<Link href="/experiments" />}>
                <FlaskConicalIcon />
                <span>Experiment Map</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
            <SidebarMenuItem>
              <SidebarMenuButton isActive={pathname === "/figure-style"} render={<Link href="/figure-style" />}>
                <PaletteIcon />
                <span>Figure Style</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarGroup>
        <SidebarGroup>
          <SidebarGroupLabel>Chapters</SidebarGroupLabel>
          <SidebarMenu>
            {chapters.map((chapter) => {
              const top = chapter.sections.filter((s) => s.level === 1);
              const open = toggled[chapter.id] ?? chapter.id === currentChapter;
              return (
                <Collapsible
                  key={chapter.id}
                  open={open}
                  onOpenChange={(next) => setToggled((prev) => ({ ...prev, [chapter.id]: next }))}
                  render={<SidebarMenuItem />}
                >
                  <SidebarMenuButton
                    isActive={current === chapter.id}
                    render={<Link href={`/s/${chapter.id}`} />}
                    title={chapter.title}
                  >
                    <span className="truncate">{chapter.title}</span>
                  </SidebarMenuButton>
                  {top.length > 0 && (
                    <>
                      <CollapsibleTrigger
                        render={
                          <SidebarMenuAction className="data-panel-open:rotate-90 transition-transform" />
                        }
                        aria-label={`Show sections of ${chapter.title}`}
                      >
                        <ChevronRightIcon />
                      </CollapsibleTrigger>
                      <CollapsibleContent>
                        <SidebarMenuSub>
                          {top.map((section) => (
                            <SidebarMenuSubItem key={section.id}>
                              <SidebarMenuSubButton
                                isActive={current === section.id}
                                render={<Link href={`/s/${section.id}`} />}
                                title={section.title}
                              >
                                <StateDot state={section.state} />
                                <span className="truncate">{section.title}</span>
                              </SidebarMenuSubButton>
                            </SidebarMenuSubItem>
                          ))}
                        </SidebarMenuSub>
                      </CollapsibleContent>
                    </>
                  )}
                </Collapsible>
              );
            })}
          </SidebarMenu>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter className="border-t border-[var(--e2-hairline)] pt-2">
        <McpEntry />
        <HistoryEntry />
        <BackupEntry />
        <OxfordSessionEntry />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}
