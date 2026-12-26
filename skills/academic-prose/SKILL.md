---
name: academic-prose
description: >-
  Write and revise doctoral thesis prose in natural, authoritative academic English that sounds human and avoids AI writing tells.
  Use before drafting, tightening or reviewing any section in thesis/prose/ or thesis/plans/.
---

# Academic Prose

Write thesis prose the way a careful doctoral researcher writes for specialist examiners.
Every sentence must carry a verifiable claim, a boundary condition, a mechanism or a necessary logical transition.

## Core standards

1. Keep spelling consistent across the manuscript (British English by default: `colour`, `behaviour`, `normalise`, `analyse`, `modelling`, `optimise`, `generalise`).
2. Put one sentence on each line in `.tex` and `.md` files so Git diffs and change review hunks stay clean.
3. Ground every factual claim in a `Have` item from the chapter plan, a logged run on the Experiment Map or a verified entry in `references/library.bib`.
4. Never invent a citation key, a dataset count or a metric.
   Leave `% TODO(source): <claim>` when no verified source exists.
5. Prefer plain, concrete verbs and exact numbers over intensifying adjectives.
   Write `increased efficiency from 18.4\% to 21.6\% (95\% CI 21.1--22.1\%)` rather than `significantly enhanced device performance`.

## How human researchers write

- Open each paragraph with the claim or comparison the paragraph establishes, not with a throat-clearing warm-up.
- Vary sentence length naturally.
  Follow a dense technical sentence with a short sentence that states what the result rules out or enables.
- Keep one term for one concept across a section.
  Do not cycle synonyms (`approach`, `framework`, `paradigm`, `methodology`) to avoid repeating `model` or `method`.
- State limitations beside the result they bound instead of deferring all caveats to a generic paragraph at the end of the chapter.
- Distinguish observed results from interpretation.
  Use past tense for experiments you ran and present tense for established definitions, equations and figures.
- Prefer active voice when the actor matters (`We evaluated the model on batch-disjoint splits`) and passive only when the method is the focus (`Samples were annealed at 100 °C for 30 minutes`).

## AI pitfalls to eliminate before saving

Read [references/ai-tells-checklist.md](references/ai-tells-checklist.md) and scan every drafted paragraph against it before calling `thesis_edit_source`.
In particular, remove all of the following patterns:

- Lexical tells such as `delve`, `underscore`, `showcase`, `pivotal`, `crucial`, `tapestry`, `interplay`, `landscape`, `multifaceted`, `realm`, `nuanced`, `foster`, `garner`, `testament`, `vibrant`, `notably` and `importantly`.
- Contrastive cliches (`Not only X, but also Y`; `It is not merely X, rather it is Y`).
- Forced triads where three near-synonymous nouns or adjectives pad a clause (`robust, scalable and generalisable`).
- Trailing participle padding (`..., thereby highlighting the importance of...`, `..., ensuring robust performance across benchmarks`).
- Em-dash and mid-sentence colon crutches.
  Split the sentence with a period or join clauses cleanly with a comma or conjunction.
- Vague authority attributions (`Researchers increasingly recognise`, `Recent literature demonstrates`) without citing the exact authors.
- Generic closing sentences (`These findings pave the way for future breakthroughs`).
  End instead with the exact design constraint or next experiment the result determines.

## Workflow with Manuscript MCP

1. Call `thesis_get_section` with `includeRawLatex: true` to inspect the plan items and current prose.
2. Check open `To do` items and verify whether sources already exist in `references/library.bib` or `notes/papers/`.
3. Draft or revise prose in the matching `thesis/prose/*.tex` file under its exact `\label{sec:...}` heading using `thesis_edit_source`.
4. Read the drafted lines aloud mentally from an examiner's perspective.
   Delete any sentence that could appear unchanged in a different PhD thesis.
