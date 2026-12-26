import { FigureStyleEditor } from "@/components/figure-style/figure-style-editor";
import { SiteHeader } from "@/components/site-header";
import { presetStyle } from "@/lib/figure-style/schema";
import { readFigureStyle } from "@/lib/figure-style/service";
import { repoRoot } from "@/lib/repo";

export const dynamic = "force-dynamic";

export const metadata = { title: "Figure Style" };

export default async function FigureStylePage() {
  let initial = presetStyle("nature");
  let initialSeeded = true;
  let initialRevision: string | null = null;
  let initialError: string | null = null;
  try {
    const stored = await readFigureStyle(repoRoot());
    initial = stored.spec;
    initialSeeded = stored.seeded;
    initialRevision = stored.revision;
  } catch (error) {
    initialError = error instanceof Error ? error.message : "Could not read figures/style.json.";
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <SiteHeader crumbs={[{ label: "Figure Style" }]} />
      <div
        data-slot="figure-style-scroll"
        className="relative min-h-0 flex-1 overflow-y-auto overscroll-y-contain"
      >
        <FigureStyleEditor
          initial={initial}
          initialSeeded={initialSeeded}
          initialRevision={initialRevision}
          initialError={initialError}
        />
      </div>
    </div>
  );
}
