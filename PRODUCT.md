# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

Next.js 16 (App Router) with React 19 and Tailwind CSS 4.
shadcn/ui in its standard styling, as the author asked.
Vercel Labs UI SDK (vercel-labs/ui) under the interactive controls on the desk and Experiment Map.
External coding agents (Claude Code, Codex, Cursor or any MCP client) connect over Manuscript's local MCP server, keeping the app free of vendor lock-in.

## Users

The primary user is a researcher or doctoral student writing a LaTeX thesis or manuscript in a Git repository.
Each chapter has a plan file of bullets tagged Have, To do and Figure and a separate prose file with matching headings and labels.
Only the prose files are compiled into the thesis PDF.
The author works in long sessions, alone, and shares progress with supervisors or collaborators.

## Product Purpose

Manuscript lets the author write the thesis with an agent while staying in the driving seat.
The author picks a section, asks the agent to draft, fill or revise it, and reviews the changes at their own pace.
Success is a thesis that moves from plan to prose section by section, with the author able to compare and revise what stays.

## Positioning

It works directly on the author's thesis folder and plan format.
The author can keep or undo each hunk and restore earlier versions of the thesis.
The agent follows the repo's own rules and skills (`AGENTS.md`, `read-paper`, `find-papers`), so the app adds control, not a second set of conventions.

## Operating Context

- The thesis repo: `thesis/main.tex` sets the chapter order, `thesis/plans/*.tex` hold the plans, `thesis/prose/*.tex` hold the compiled chapters, `references/library.bib` holds the sources, `make check` gates every commit.
- The author can use their own editor alongside Manuscript and manage any Git commits outside the app.
- Literature work runs through external MCP agents and the `find-papers` and `read-paper` skills, and lands as notes in `notes/papers/` and entries in `references/library.bib`.
- The app runs locally as the Mac app, which `npm run mac` builds and installs, or with `npm run dev` inside `manuscript/` for work on the app itself.

## Capabilities and Constraints

- Map of every chapter and section in `main.tex` order, with Have, To do and Figure counts and words of prose.
- A writing desk per section: the plan, the prose, and a conversation with the agent.
- Discuss structure on the Map opens an agent panel for the whole thesis: it judges the order of chapters and sections, and the author can review its moves and renames.
- The LaTeX tab opens the prose section, with syntax colours, autosave and a PDF preview.
  Show the whole thesis opens every source.
- Save copy keeps a named version of the thesis files on disk.
- Version history stores automatic saves and lets the author compare and replace a single file or the whole thesis.
  Manuscript saves a safety copy of the current files before replacing them.
- The agent edits files only under `thesis/`, `notes/`, `references/`, `figures/` and `findings/`, and never runs Git commands that write.
  PDFs arrive in `sources/papers/` only through `mcp__research__add_source`, which checks each one before it saves it.
- Manuscript saves versions before and after each agent run.
  Pending reviews do not block later edits.
- The agent can show things on the desk: open the Changes tab, switch the LaTeX source view, filter the plan and point at one of its changes while it works.
- Keep, undo and restore are available only to the author.
- Text rules from the repo hold: British English, one sentence per line, no invented citations.
- Open decision: the product name; "Manuscript" is a working name.
- Open decision: how other students' repos describe their plan format, for the later release.

## Brand Commitments

Standard shadcn/ui styling, chosen by the author: no custom visual world.
Minimal interface where text is used deliberately.

## Evidence on Hand

The included `examples/minimal-thesis` workspace and the automated test suite covering thesis parsing, LaTeX editing, bibliography verification, figure management and the Experiment Map.
No user testimonials or vanity metrics exist; do not invent them.

## Product Principles

- The author can review, undo or replace the text the agent writes.
- The plan is the source: drafts trace back to plan items, figures and real references.
- Show the state of the work, not the activity around it.
- Quiet by default: words carry the meaning, and every label earns its place.
- Use the repo's own rules and tools instead of inventing new ones.

## Accessibility & Inclusion

WCAG 2.2 AA: full keyboard use, visible focus, and contrast that holds in light and dark themes.
