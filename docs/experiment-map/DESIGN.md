---
name: Experiment Map
description: A plain shadcn neutral working tool that maps every experiment in time and shows what is missing.
colors:
  background: "oklch(1 0 0)"
  foreground: "oklch(0.145 0 0)"
  primary: "oklch(0.205 0 0)"
  primary-foreground: "oklch(0.985 0 0)"
  muted: "oklch(0.97 0 0)"
  muted-foreground: "oklch(0.556 0 0)"
  border: "oklch(0.922 0 0)"
  ring: "oklch(0.708 0 0)"
  destructive: "oklch(0.577 0.245 27.325)"
  status-fail: "oklch(0.52 0.2 27)"
  status-open: "oklch(0.52 0.13 58)"
  status-void: "oklch(0.52 0 0)"
  status-not-run: "oklch(0.52 0 0)"
  status-killed: "oklch(0.205 0 0)"
  status-pass: "oklch(0.5 0.12 163)"
  status-idea: "oklch(0.5 0.03 250)"
  status-proposed: "oklch(0.5 0.15 300)"
  status-approved: "oklch(0.5 0.14 255)"
  status-running: "oklch(0.5 0.1 215)"
typography:
  title:
    fontFamily: "Geist Variable, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 600
    lineHeight: 1.25
  body:
    fontFamily: "Geist Variable, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.5
  label:
    fontFamily: "Geist Variable, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 500
    lineHeight: 1.33
rounded:
  sm: "0.375rem"
  md: "0.5rem"
  lg: "0.625rem"
  4xl: "1.625rem"
spacing:
  xs: "4px"
  sm: "8px"
  md: "16px"
components:
  button-default:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.primary-foreground}"
    rounded: "{rounded.md}"
    height: "32px"
    padding: "0 10px"
  button-outline:
    backgroundColor: "{colors.background}"
    textColor: "{colors.foreground}"
    rounded: "{rounded.md}"
    height: "32px"
  input:
    backgroundColor: "{colors.background}"
    textColor: "{colors.foreground}"
    rounded: "{rounded.md}"
    height: "32px"
    padding: "4px 10px"
  badge:
    textColor: "{colors.foreground}"
    rounded: "{rounded.4xl}"
    height: "20px"
    padding: "2px 8px"
  chip:
    backgroundColor: "{colors.background}"
    textColor: "{colors.foreground}"
    rounded: "{rounded.md}"
    padding: "4px 8px"
---

# Design System: Experiment Map

This is a record from when the map was a separate Vite app, so its paths and tools are out of date.

## Overview

**Creative North Star: "The Lab Wall Chart"**

This is plain shadcn/ui on the neutral base colour, played straight.
Time runs left to right.
Every experiment sits on its line of work at its month, so gaps in time, owners and evidence show at a glance.
The look is Vercel-crisp in badges and type, and Notion-soft on the board and notes.

The ground is white and the ink is near-black.
Colour appears only as quiet tinted status badges and as dashed outlines on missing slots.
Density is high but calm: small 12px labels, hairline borders, no big stat cards.

**Key Characteristics:**
- Neutral greys on white, Geist Variable throughout.
- Hairline 1px borders carry structure; shadows are almost absent.
- Status is a tinted vocabulary: six verdicts from the chapter and four card stages; "missing" is always a dashed outline.
- Radius 0.625rem as the base; badges are fully pill-shaped.

## Colors

A neutral grey scale with six verdict colours and four card-stage colours. Nothing else is saturated.

### Primary
- **Near-Black Ink** (oklch(0.205 0 0)): primary buttons, selected tab, the "killed" badge fill, the "Today" marker and text selection.

### Neutral
- **White Ground** (oklch(1 0 0)): page, cards, popovers.
- **Soft Ink** (oklch(0.145 0 0)): body text.
- **Pale Wash** (oklch(0.97 0 0)): muted fills, lane boxes (at 40%), era brackets (at 60%), hover.
- **Quiet Grey** (oklch(0.556 0 0)): secondary text and dashed hand-off connectors (at 70%).
- **Hairline** (oklch(0.922 0 0)): every border and input stroke.
- **Focus Grey** (oklch(0.708 0 0)): focus ring (3px at 50%).

### Status
- **Fail Red** (oklch(0.52 0.2 27)): fail badge, text on a 10% tint.
- **Open Amber** (oklch(0.52 0.13 58)): open badge, and the dashed outline of any missing slot.
- **Void Grey** (oklch(0.52 0 0)): void badge, struck through, on muted fill.
- **Not-Run Grey** (oklch(0.52 0 0)): not-run badge, dashed border, transparent fill.
- **Killed Ink** (oklch(0.205 0 0)): killed badge, solid fill with white text.
- **Pass Green** (oklch(0.5 0.12 163)): pass badge, text on a 10% tint.

### Card stages
Agent cards add four stages before a verdict, each as text on a 10% tint.

- **Idea Slate** (oklch(0.5 0.03 250)): idea, a question with no spec yet.
- **Proposed Violet** (oklch(0.5 0.15 300)): the spec waits for approval.
- **Approved Blue** (oklch(0.5 0.14 255)): the author approved this exact spec.
- **Running Teal** (oklch(0.5 0.1 215)): a run is in progress.

### Named Rules
**The Dashed Means Missing Rule.** A dashed outline means a slot is empty or a thing is not yet real: missing owner, dataset, model, hand-off connector, not-run badge, planned-experiment card. Never use dashes for decoration.

**The Quiet Tint Rule.** Status badges use the colour at 10% fill with full-strength text. Only "killed" is a solid fill.

## Typography

**Display Font:** none; headings use the same face.
**Body Font:** Geist Variable (with sans-serif)
**Label/Mono Font:** the browser monospace for the source path only.

**Character:** One family, small sizes, medium weight for emphasis. Numbers use tabular figures.

### Hierarchy
- **Title** (600, 14px, tight): the app title.
- **Body** (400, 14px, 1.5): sheet text, board card titles (medium).
- **Label** (500, 12px): chip titles, lane names, era names, badges, axis months.
- **Caption** (400, 12px, muted): dates, counts, slot values, results.

### Named Rules
**The Tabular Numbers Rule.** Dates, counts and months use the `tabular` class so columns line up.

## Layout

A fixed-height app: a 56px header, a status filter row, and a full-bleed main area.
The timeline has a sticky lane column at left and a sticky month axis with era brackets on top.
Months are at least 48px wide; empty runs of three or more months collapse into one labelled break column (132px).
Chips are 196x44px (compact) or 248x104px (detailed) with 6-8px gaps.
Header and filter rows use 16px side padding and 8-24px gaps; below `md` the header wraps and buttons shrink to icons.

## Elevation & Depth

Flat by default. Depth comes from 1px borders and pale tonal fills, not shadows.
Chips carry `shadow-xs`; board sticky notes `shadow-sm`; their floating toolbar `shadow-md`; popovers use shadcn defaults.

### Named Rules
**The Hairline First Rule.** Separate with a border or a pale wash before reaching for a shadow.

## Shapes

Rounded but restrained. Base radius 0.625rem: lane boxes, chips and inputs sit at 8-10px, era brackets at 6px, slot outlines at 4px, status badges and owner dots are full pills. Hand-off connectors are 1.5px dashed lines (5 4) in muted grey.

## Components

### Buttons
- **Shape:** 8px radius, 32px high (28px small, 24px extra small, icon squares 24-32px).
- **Primary:** near-black fill, white text.
- **Outline / Ghost:** hairline border or none; pale wash on hover.
- **Focus:** 3px ring at 50% over a grey border; pressed state moves 1px down.

### Chips (timeline experiment)
- **Style:** white card, hairline border, 8px radius, `shadow-xs`; status icon, truncated 12px title, owner dot, then models and datasets.
- **State:** hover darkens border and fills pale; selected has a near-black border; filtered-out chips fade to 25% and leave the tab order.

### Status Badge
- **Style:** pill, 20px high, icon plus label, quiet tint per status.

### Inputs / Fields
- **Style:** 32px, hairline border, transparent fill, 8px radius.
- **Focus:** grey border with 3px ring.

### Navigation
- **Style:** shadcn Tabs for Timeline and Board; status toggles with counts in the filter row.

### Board cards
- Experiment card: 270px wide card with dashed border when planned.
- Sticky note: 200px, tinted yellow, blue, green, pink or grey (100 fill, 200 border) with near-black text.

## Do's and Don'ts

### Do:
- **Do** use shadcn/ui and React Flow UI parts and the neutral tokens before anything custom.
- **Do** show every missing value by name ("no owner", "no dataset", "no model") in muted italic, outlined dashed amber when Show gaps is on.
- **Do** keep status as icon plus label, never colour alone.
- **Do** use 12px labels with tabular numbers for dense data.

### Don't:
- **Don't** build big stat cards or an era-by-era card shelf that hides time.
- **Don't** invent a value that the source does not hold.
- **Don't** add accent colours outside the ten status colours and the sticky-note tints.
- **Don't** use shadows to separate surfaces that a hairline can separate.
