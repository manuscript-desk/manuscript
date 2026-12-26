---
version: 1
slug: "manuscript-src-app-page-tsx"
primary_target: "manuscript/src/app/page.tsx"
related_targets: ["manuscript/src/app/s/[...id]/page.tsx"]
---

# Manuscript: map and desk

Scope: the whole app, `manuscript/src/app` (map at `/`, desk at `/s/[...id]`).
Mode: Operate.
Audience and job: the thesis author picks a section, has the agent draft or revise it, and keeps or undoes each change.
Content: the real chapter plans parsed from `thesis/`; no synthetic data in the product.
Constraints: standard shadcn/ui styling (pinned by the author); AI Elements for all agent text; minimal, deliberate text.

## Direction contract

seed: none (world pinned by the brief: standard shadcn/ui styling, quality bar the shadcn examples, the Vercel dashboard and Notion)

THESIS: The thesis is a list of sections, each with a state you can read at a glance; the desk turns one section from plan into prose under the author's hand. It refuses the chat-first AI app where the conversation is the product and the document is an attachment.

OWN-WORLD: shadcn base-nova, neutral base, Geist Sans for all text and Geist Mono only for file paths, line numbers and LaTeX source. Restrained colour: neutral ground and sidebar layer, primary only for the one action that moves work forward, amber for open to-dos, green for kept changes, destructive red only for undo-confirm states. Hairline separators, no cards around lists.

STORY: The author opens the map and sees which sections are planned, in draft or written, and how many to-dos each still holds. They open one, read its plan beside its prose, ask the agent to draft from the plan, watch the change arrive, keep what is right, undo the rest, and commit.

FIRST VIEWPORT: Sidebar with chapters in thesis order; the map lists each chapter's sections as rows: title, state, open to-dos, words. One line under the thesis title states the whole thesis in numbers as a sentence.

SIGNATURE: The keep-or-undo review: each agent change appears as rendered prose with its old text struck through, and one keystroke keeps or undoes it.

RISK: Standard styling can read as generic; the craft has to live in the text, the states and the review flow.
