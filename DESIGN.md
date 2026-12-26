---
name: Manuscript
description: A local desk for writing a thesis with an agent, in standard shadcn styling with colour that carries meaning only.
colors:
  primary: "#1b4ed8"
  primary-dark: "#346bf1"
  ground: "#fcfcfc"
  ground-dark: "#0a0a0a"
  ink: "#27272a"
  ink-dark: "#f5f5f5"
  sidebar: "#fafafa"
  sidebar-dark: "#111111"
  surface-muted: "#f4f4f5"
  surface-muted-dark: "#191919"
  ink-muted: "#71717b"
  ink-muted-dark: "#a1a1aa"
  hairline: "#e4e4e7"
  hairline-dark: "#27272a"
  field-border: "#d4d4d8"
  written-teal: "#0d9488"
  written-teal-dark: "#2dd4bf"
  to-do-amber: "#d97706"
  to-do-amber-dark: "#fbbf24"
  pointer-purple: "#9333ea"
  pointer-purple-dark: "#c084fc"
  destructive: "#dc2626"
  destructive-dark: "#fb414a"
typography:
  title:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1.5rem"
    fontWeight: 600
    lineHeight: 1.33
    letterSpacing: "-0.025em"
  headline:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1.25rem"
    fontWeight: 600
    lineHeight: 1.4
    letterSpacing: "-0.025em"
  body:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.43
  prose:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 400
    lineHeight: "1.75rem"
  label:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 400
    lineHeight: 1.33
  code:
    fontFamily: "Geist Mono, ui-monospace, monospace"
    fontSize: "0.75rem"
    fontWeight: 400
    lineHeight: 1.33
rounded:
  sm: "0.375rem"
  md: "0.5rem"
  lg: "0.625rem"
  xl: "0.875rem"
  pill: "9999px"
spacing:
  xs: "8px"
  sm: "12px"
  md: "16px"
  lg: "24px"
  page-top: "40px"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "#ffffff"
    typography: "{typography.body}"
    rounded: "{rounded.lg}"
    height: "32px"
    padding: "0 10px"
  button-outline:
    backgroundColor: "{colors.ground}"
    textColor: "{colors.ink}"
    rounded: "{rounded.lg}"
    height: "32px"
    padding: "0 10px"
  button-outline-hover:
    backgroundColor: "{colors.surface-muted}"
  button-ghost-hover:
    backgroundColor: "{colors.surface-muted}"
  button-xs:
    typography: "{typography.label}"
    rounded: "{rounded.md}"
    height: "24px"
    padding: "0 8px"
  input:
    textColor: "{colors.ink}"
    rounded: "{rounded.lg}"
    height: "32px"
    padding: "4px 10px"
  hunk-row:
    rounded: "{rounded.lg}"
    padding: "12px"
---

<!-- markdownlint-disable MD024 MD025 MD036 -->

# Design System: Manuscript

## Overview

**Creative North Star: "The Ruled Page"**

Manuscript is standard shadcn base-nova, kept plain on purpose.
The author asked for standard shadcn styling, minimalism and intentional text.
The bar is the shadcn examples, the Vercel dashboard and Notion.
There is no custom visual world: the craft lives in the words, the states and the keep-or-undo review.

The ground is a near-white page with a slightly cooler sidebar layer, separated by hairlines rather than cards.
Lists are tables and ruled rows.
Text is Geist Sans at small sizes, tight at the top and generous in the prose column.
Colour carries meaning only, and state words stay in the foreground or muted foreground colour.

**Key Characteristics:**

- Standard shadcn/ui parts; the app adds layout and text, not a new look.
- Hairline separators and one bordered, divided list for hunks; no cards around lists.
- Five hues, each with one job; neutrals follow shadcn zinc so hovers stay visible.
- Light and dark themes with the same roles.
- Agent text always renders through Vercel AI Elements.

## Colors

A neutral zinc ground with one blue and four signal hues.
Hues come from the T3 chat theme the author's prototypes used; the neutrals follow shadcn zinc.
Dark values are in the frontmatter as `*-dark` keys and swap in under the `.dark` class.

### Primary

- **Focus Blue** (`{colors.primary}`): the primary action, the focus ring and the author's selection.
  `--ring` and `--sidebar-primary` use the same value.

### Secondary

- **Written Teal** (`{colors.written-teal}`, `--chart-2`): written sections and kept changes.
  Also the added-text tint (10% fill) and underline in rendered hunks, and the "Kept" check icon.
- **To-do Amber** (`{colors.to-do-amber}`, `--chart-3`): open to-dos and the drafting state dot.
  Also the drift warning icon on a file edited after a run.

### Tertiary

- **Pointer Purple** (`{colors.pointer-purple}`, `--chart-4`): used for one thing, the ring on the change the agent points at.
- **Destructive Red** (`{colors.destructive}`): errors and deletions, such as struck-through old text (10% fill), the error icon and the destructive button.

### Neutral

- **Page Ground** (`{colors.ground}`): the page; cards and popovers are white (#ffffff).
- **Ink** (`{colors.ink}`): body text and foreground.
- **Quiet Ink** (`{colors.ink-muted}`): state words, counts, hints and captions.
- **Sidebar Layer** (`{colors.sidebar}`): the sidebar, one step off the page.
- **Muted Surface** (`{colors.surface-muted}`): hover, secondary and accent fills.
- **Hairline** (`{colors.hairline}`): borders and separators; `{colors.field-border}` for inputs.

### Named Rules

**The Meaning-Only Colour Rule.** A hue appears only where it names a state: teal for written or kept, amber for to do or drafting, red for errors and deletions, blue for the author's focus and selection, purple for the change the agent points at.
The LaTeX source editor is the author's requested exception, with syntax colours for commands, arguments, braces, mathematics, numbers and comments in both themes.
Everywhere else colour still carries meaning only.

**The Plain Words Rule.** State words stay foreground or muted foreground.
The state is carried by a 6px dot or an icon beside the word, never by coloured small text.

**The Zinc Hover Rule.** Neutral surfaces keep a visible step from the ground, so a hover or selected row can be seen.

## Typography

**Display Font:** Geist Sans (with the system sans stack)
**Body Font:** Geist Sans
**Label/Mono Font:** Geist Mono, only for file paths, line numbers and LaTeX source

**Character:** One quiet sans for everything, with mono reserved for text that is code.
Hierarchy comes from size and weight, not from a second face.

### Hierarchy

- **Title** (600, 1.5rem, tight tracking `-0.025em`): the thesis title on the map.
- **Headline** (600, 1.25rem, tight tracking): the section title on the desk.
- **Prose** (400, 15px, 1.75rem line height): the section text, in a column capped at 72ch.
- **Body** (400, 0.875rem; 500 on buttons): rows, status lines, buttons, inputs.
- **Label** (400, 0.75rem; 500 on extra-small buttons): hunk meta, hints, extra-small buttons, captions.
- **Code** (400, 0.75rem, Geist Mono): file paths, `line N`, and LaTeX source.

### Named Rules

**The Mono-For-Code Rule.** Geist Mono marks text that is code or a path.
It is never used to make prose look technical.

**The Tabular Numbers Rule.** Counts and line numbers use tabular figures (the `tabular` utility) so columns align.

## Layout

The map is a single column, `max-w-4xl`, with `px-6` and a `pt-10` start, holding a table of sections: title, state, to do, words.
Chapters are separate table bodies in thesis order, each with a heading row.
Columns after the title hide below `sm`.
The header's `Discuss structure` button opens a structure panel on the right of the thesis Map.
From 1024 px wide the panel sits beside the table, and below that it takes the table's place under the header.
It uses the desk's agent panel parts, so it looks the same: a `Panel` tab list with Agent and Changes, and the same change review.
While a run is active, earlier changes stay listed with Keep and Undo off.

The desk is a resizable two-panel split: the section on the left (default 54%, minimum 34%) and the agent panel on the right (46%, minimum 30%).
The prose column is `max-w-[72ch]` with `px-5` and `md:px-8`.
The changes view stacks a status bar and a scrolling list of files and hunks (`px-4 py-4`, `space-y-6`).
Spacing follows the Tailwind 4px step: 8, 12, 16 and 24 for the common gaps.
The header holds breadcrumbs, the section search and the theme switch; the sidebar lists chapters in order.

## Elevation & Depth

Flat by default.
Depth comes from tonal layers (page, sidebar, muted surface) and 1px hairlines.
Only floating parts lift: menus, selects and hover cards use `shadow-md` with a `ring-1 ring-foreground/10`, and sheets and sub-menus use `shadow-lg`.

### Named Rules

**The Hairline Over Card Rule.** Group rows with separators or one bordered, divided list.
Do not wrap each item in a card.

## Shapes

Gently rounded, from a single `--radius` of 0.625rem.
The scale is derived: sm 0.6x (0.375rem), md 0.8x (0.5rem), lg 1x, xl 1.4x.
Buttons, inputs and the hunk list use `lg`; extra-small buttons use `md`; badges are pills.
State markers are 6px dots.
Inline diff marks use `rounded-sm` with a small negative margin so text keeps its alignment.

## Components

Standard shadcn base-nova parts on Base UI.
Tabs, switch, toggle and toggle-group run on Vercel Labs UI SDK parts with the shadcn classes kept.
Agent chat renders through official shadcn/ui AI Elements (`message`, `message-scroller`, `bubble`, `trace`, `code-block`, `item`, `progress`) alongside `InputGroup`, `Empty` and `Streamdown`.
References use inline citation chips with standard hover cards and menus, and sentence drop targets use a primary tint and a dashed preview.
A chip for a key missing from the library gets a red warning icon on a 10% red fill, and failure lines in the panel keep plain text beside a red icon.
Figures use a 64 by 48 pixel thumbnail tile on a muted surface beside hairline rows, with colour only on problem icons.
PDF files show a lazy first-page image on white in both the Figures tab and the Experiment Sheet.
A failed image becomes a grey PDF tile, and expanded previews in the Figures tab offer Retry and Open file alongside it while the original file remains available from its link.
The Figures tab retries when the file changes.
Linux and Macs without the helper show the same grey tile.

The server uses a Swift CoreGraphics helper in a static `sandbox-exec` jail.
It accepts up to 16 MiB per PDF and serves at most 4 MiB of PNG at up to 1,536 pixels per edge.
The helper caps its footprint at 384 MiB and its wall time at 12 seconds, with a 13-second kernel CPU limit and parent stops above 512 MiB RSS or at 15 seconds.
The sandbox denies network access, writes, forks and other programs.
The cache stores one image or permanent failure for the same content and renderer version, and a transient jail failure pauses new renders for 60 seconds unless the helper binary is reinstalled or replaced.
A native parser failure could stop the helper's own watchdog, leaving the sandbox and parent backstops.
A hostile file can use one core at reduced priority once per cache key, and a crash can leave a diagnostic report.
A file that renders nothing shows white.
Apple has deprecated `sandbox-exec`.

### Buttons

- **Shape:** rounded `lg` (0.625rem), 32px tall; `xs` is 24px at 0.75rem.
- **Primary:** Focus Blue fill with white text, for the one action that moves work forward.
- **Outline / Ghost:** outline for Keep, ghost for Undo; hover fills with Muted Surface.
- **Focus:** a 3px ring in the primary colour at 50%, with a border shift.
- **Destructive:** a 10% red fill with red text, never a solid red block.

### Inputs / Fields

- **Style:** 32px tall, 1px field border, transparent fill, `lg` radius.
- **Focus:** border becomes the ring colour with a 3px ring at 50%.
- **Error:** `aria-invalid` turns the border and ring red.

### Navigation

- A sidebar of chapters with expandable sections, a breadcrumb header that collapses middle crumbs below `md`, and a command-palette section search.
- State dots in rows: ringed empty, grey planned, amber drafting, teal written.

### Tables

- Hairline row separators, a header row with no hover fill, right-aligned tabular counts, and a dash for zero.

### Change review (signature)

- Each hunk is a focusable row in one divided, bordered list: line number in mono at the left, Keep and Undo at the right, rendered prose below.
- Removed text is struck through on a 10% red fill; added text is underlined on a 10% teal fill; one line of context sits above and below, truncated and muted.
- A switch shows LaTeX source in a mono block instead.
- Keys: Enter keeps, Backspace or Delete undoes, arrow keys or j and k move to the next pending hunk.
- Kept shows a teal check and the word "Kept" in muted text; Undone dims the row to 60%.
- The change the agent points at gets a 2px inset purple ring.
- While a run is live the same list shows as a read-only preview; the buttons are disabled and a line says the final list may differ.

## Do's and Don'ts

### Do

- **Do** use standard shadcn parts and classes before writing new ones.
- **Do** give each hue one job and keep to the Meaning-Only Colour Rule.
- **Do** write state as a plain word in foreground or muted foreground, with a dot or icon beside it.
- **Do** use Geist Mono only for paths, line numbers, LaTeX and hashes.
- **Do** separate with hairlines and keep lists as tables or one divided list.
- **Do** render all agent text through AI Elements.
- **Do** keep every surface usable in both light and dark themes.

### Don't

- **Don't** colour state words; use a dot, icon or fill instead.
- **Don't** put cards around list items.
- **Don't** use primary blue for anything other than the one forward action, the focus ring and selection.
- **Don't** use purple for anything except the change the agent points at.
- **Don't** add a decorative second typeface or custom shadows.
