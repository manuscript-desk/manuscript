---
version: 1
slug: "src-app-tsx"
primary_target: "src/App.tsx"
related_targets: []
---

# Experiment Map surface

Scope: the whole app (Timeline view and Board view). Mode: Operate.
Audience: the thesis author, solo or screen-sharing to supervisors. Job: see every experiment, its result, and what is missing; plan the next ones.
Constraints: shadcn/ui and React Flow UI only; throwaway; data parsed live from `thesis/plans/chapter-1.tex` through `src/experiment-map/chapter/` (originally via `scripts/extract.py`); never invent facts.

## Direction contract

THESIS: A plain shadcn working tool where time runs left to right and every experiment sits on its line of work at its month, so gaps in time, owners and evidence show at a glance. It refuses the dashboard of big stat cards and the era-by-era card shelf that hides time.

OWN-WORLD: shadcn neutral on a white ground, Geist, radius 0.625rem, hairline borders, quiet tinted status badges (fail red, open amber, void grey, not run outlined, killed near-black, pass green), dashed outlines for any missing slot. Vercel-crisp badges and type, Notion-soft board and notes.

STORY: The author sees every experiment across lanes of work, long calendar breaks, hand-offs between approaches, and missing owners, datasets and figures. They open one to read what it asked, what it taught and what is still missing. On the board they drag cards, add notes and planned experiments, and link them to plan the next work.

FIRST VIEWPORT: One header row: title with source path, Timeline and Board tabs, search, filter menu, Show gaps toggle. One row of status toggles with counts that filter. Then the timeline: sticky lane column at left, sticky month axis with era brackets on top, compact experiment chips in lane rows, a labelled break column, thin dashed hand-off connectors with short labels. Clicking a chip opens the detail sheet.

FORM: the category standard, played straight (the standing exit), seed:66a2f907870ea795. Signature interaction: Show gaps, which outlines every missing slot and lists the counts that filter to them.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
