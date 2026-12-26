import Link from "next/link";

import { PaneSurface, PaneToggle } from "@/components/writing/split";
import { NoThesis } from "@/components/no-thesis";
import { SectionSearch } from "@/components/section-search";
import { SiteHeader } from "@/components/site-header";
import { StateLabel } from "@/components/state-dot";
import { EditTitle } from "@/components/title/edit-title";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { getThesis } from "@/lib/data";
import { summary } from "@/lib/state";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";

function Count({ value }: { value: number }) {
  if (value === 0) return <span className="font-mono text-xs text-[var(--e2-ink-muted)]">–</span>;
  return (
    <span className="font-mono text-xs tabular text-[var(--e2-ink-secondary)]">{value.toLocaleString("en-GB")}</span>
  );
}

export default async function MapPage({ searchParams }: PageProps<"/">) {
  const loaded = await getThesis();
  if (!loaded.ok) {
    return (
      <>
        <SiteHeader crumbs={[{ label: "Map" }]} />
        <NoThesis root={loaded.root} error={loaded.error} />
      </>
    );
  }
  const { chapters, title, subtitle, edit } = loaded;

  const params = await searchParams;

  return (
    <>
      <PaneSurface alias={params.pane === "mcp" || params.agent === "structure"} />
      <SiteHeader crumbs={[{ label: "Map" }]}>
        <SectionSearch chapters={chapters} />
        <PaneToggle map />
      </SiteHeader>
      <main className="mx-auto w-full max-w-4xl bg-[var(--e2-page)] px-6 pb-24 pt-10">
        <div className="flex items-start justify-between gap-4 border-b border-[var(--e2-hairline)] pb-6">
          <div className="min-w-0">
            <h1 className="font-sans text-[1.75rem] leading-tight font-bold tracking-tight text-balance text-[var(--e2-ink)]">{title}</h1>
            {subtitle && <p className="mt-1.5 max-w-[65ch] font-serif text-[1.0625rem] leading-relaxed text-[var(--e2-ink-secondary)] text-balance">{subtitle}</p>}
            <p data-map-summary className="mt-2.5 max-w-[65ch] text-xs font-medium text-[var(--e2-ink-muted)]">{summary(chapters)}</p>
          </div>
          <EditTitle title={edit.title} subtitle={edit.subtitle} />
        </div>

        <Table className="mt-8">
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="w-full">Section</TableHead>
              <TableHead className="hidden w-32 sm:table-cell">State</TableHead>
              <TableHead className="hidden w-20 text-right sm:table-cell">To do</TableHead>
              <TableHead className="hidden w-20 text-right sm:table-cell">Words</TableHead>
            </TableRow>
          </TableHeader>
          {chapters.map((chapter) => (
            <TableBody key={chapter.id} aria-labelledby={`chapter-${chapter.id}`}>
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={4} className="whitespace-normal break-words pt-8 pb-2">
                  <h2 id={`chapter-${chapter.id}`} className="font-sans text-[0.9375rem] font-semibold tracking-tight text-[var(--e2-ink)]">
                    <Link
                      href={`/s/${chapter.id}`}
                      className="rounded-[var(--e2-radius-control)] hover:text-[var(--e2-primary)] hover:underline"
                    >
                      {chapter.title}
                    </Link>
                  </h2>
                </TableCell>
              </TableRow>
              {chapter.sections.map((section) => (
                <TableRow key={section.id} className="group">
                  <TableCell className={cn("whitespace-normal py-2.5", section.level === 3 ? "pl-11" : section.level === 2 && "pl-7")}>
                    <Link
                      href={`/s/${section.id}`}
                      className={cn(
                        "block rounded-[var(--e2-radius-control)] group-focus-within:underline hover:text-[var(--e2-primary)]",
                        section.level > 1 ? "text-[var(--e2-ink-muted)]" : "font-medium text-[var(--e2-ink)]",
                      )}
                    >
                      {section.title}
                    </Link>
                    <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground sm:hidden">
                      <StateLabel state={section.state} />
                      {section.todo > 0 && <span className="tabular">{section.todo} to do</span>}
                      {section.words > 0 && (
                        <span className="tabular">
                          {section.words.toLocaleString("en-GB")} {section.words === 1 ? "word" : "words"}
                        </span>
                      )}
                    </span>
                  </TableCell>
                  <TableCell className="hidden py-2.5 sm:table-cell">
                    <StateLabel state={section.state} />
                  </TableCell>
                  <TableCell className="hidden py-2.5 text-right sm:table-cell">
                    <Count value={section.todo} />
                  </TableCell>
                  <TableCell className="hidden py-2.5 text-right sm:table-cell">
                    <Count value={section.words} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          ))}
        </Table>
      </main>
    </>
  );
}
