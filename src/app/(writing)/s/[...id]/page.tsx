import path from "node:path";
import { notFound } from "next/navigation";

import { PaneToggle } from "@/components/writing/split";
import { Desk, type DeskUnit } from "@/components/desk/desk";
import type { RedlineData } from "@/components/desk/redline-strip";
import { NoThesis } from "@/components/no-thesis";
import { SectionSearch } from "@/components/section-search";
import { SiteHeader, type Crumb } from "@/components/site-header";
import { diff as diffHistory, list as listHistory } from "@/lib/history";
import { latexWorkspace } from "@/lib/latex/workspace";
import type { SourcePath } from "@/lib/latex/types";
import { getThesis } from "@/lib/data";
import { findSection } from "@/lib/thesis";
import type { Section } from "@/lib/types";

export const dynamic = "force-dynamic";

function trail(sections: Section[], id: string): Section[] {
  for (const section of sections) {
    if (section.id === id) return [section];
    const inner = trail(section.children, id);
    if (inner.length) return [section, ...inner];
  }
  return [];
}

async function unitFor(params: PageProps<"/s/[...id]">["params"]) {
  const { id } = await params;
  const sectionId = id.map(decodeURIComponent).join("/");
  const loaded = await getThesis();
  if (!loaded.ok) return { loaded } as const;
  const found = findSection(loaded.thesis, sectionId);
  if (!found) notFound();
  return { loaded, sectionId, found } as const;
}

export async function generateMetadata({ params }: PageProps<"/s/[...id]">) {
  const result = await unitFor(params);
  if (!("found" in result) || !result.found) return {};
  const { chapter, section } = result.found;
  return { title: (section ?? chapter).title };
}

export default async function DeskPage({ params }: PageProps<"/s/[...id]">) {
  const result = await unitFor(params);
  const { loaded } = result;
  if (!loaded.ok) {
    return (
      <>
        <SiteHeader crumbs={[{ label: "Map", href: "/" }]} />
        <NoThesis root={loaded.root} error={loaded.error} />
      </>
    );
  }
  if (!("found" in result) || !result.found) notFound();
  const { chapter, section } = result.found;

  const crumbs: Crumb[] = [
    { label: "Map", href: "/" },
    { label: chapter.title, href: `/s/${chapter.id}` },
    ...(section ? trail(chapter.sections, section.id) : []).map((s) => ({
      label: s.title,
      href: `/s/${s.id}`,
    })),
  ];

  const target = section ?? chapter;
  const children = section ? section.children : chapter.sections;
  const files = (sections: Section[]): string[] => sections.flatMap((child) => [child.file, ...files(child.children)]);
  const reads = await Promise.allSettled([...new Set([target.file, target.proseLocation?.file ?? target.file, ...files(children)])].map((file) => latexWorkspace(loaded.storage).read(file as SourcePath)));
  const sources = reads.flatMap((read) => read.status === "fulfilled" ? [read.value] : []);
  const prosePath = target.proseLocation?.file ?? target.file;
  let redline: RedlineData | null = null;
  try {
    const snapshots = await listHistory(loaded.storage, { path: prosePath, limit: 1 });
    const latest = snapshots[0];
    if (latest) {
      const files = await diffHistory(loaded.storage, latest.id, "working", [prosePath]);
      const changed = files.find((item) => item.hunks.some((hunk) => hunk.lines.length > 0));
      if (changed) {
        redline = { snapshotId: latest.id, snapshotLabel: latest.label, file: changed };
      }
    }
  } catch {
    // History may be uninitialised on a fresh workspace.
  }

  const unit: DeskUnit = {
    id: result.sectionId,
    kind: section ? "section" : "chapter",
    title: target.title,
    label: target.label,
    file: target.file,
    absFile: path.join(loaded.root, target.file),
    line: target.line,
    endLine: target.endLine,
    planLocation: target.planLocation ? { ...target.planLocation, absFile: path.join(loaded.root, target.planLocation.file) } : null,
    proseLocation: target.proseLocation ? { ...target.proseLocation, absFile: path.join(loaded.root, target.proseLocation.file) } : null,
    items: target.items,
    prose: target.prose,
    counts: target.counts,
    children,
    sources,
    redline,
  };

  return (
    <>
      <SiteHeader crumbs={crumbs}>
        <SectionSearch chapters={loaded.chapters} /><PaneToggle />
      </SiteHeader>
      <div className="flex min-h-0 flex-1 flex-col">
        <Desk key={unit.id} unit={unit} />
      </div>
    </>
  );
}
