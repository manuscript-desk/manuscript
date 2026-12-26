# Product

<!-- impeccable:product-schema 1 -->

This is a record from when the map was a separate Vite app, so its paths and tools are out of date.

## Platform

web

## Stack

React with Vite, shadcn/ui and React Flow UI (the React Flow team's shadcn registry) for most interface parts, and UI SDK (`@ui-sdk/react`, from vercel-labs/ui) for the controls the agent can see and steer.
The user chose shadcn/ui on 2026-11-18; on 2026-11-23 he dropped the rule that the app stays inside that library and asked for UI SDK.
The look stays plain shadcn: UI SDK parts carry no styles, so they use the same Tailwind classes.

## Users

A researcher or doctoral candidate planning and auditing experiments on a laptop.
Supervisors and collaborators see the same screen through screen-share in meetings, so every card is safe to show: aggregate numbers only, no participant identifiers and no raw private records.
An external coding agent is the second user.
The author looks at the board and guides the agent; the agent writes cards and specs, runs the experiments, and puts the results on the cards.

## Product Purpose

A glanceable map of every computational or laboratory experiment across a research programme.
Each experiment shows what was asked, who ran it, which dataset and which model family it used, the verdict, what it taught, and what is still missing.
Success is that the author can see the gaps at a glance, plan the next experiments on the board with the agent, approve each run with one button, and explain all of it to supervisors.

## Positioning

Finished experiments come straight from the thesis experiment map in `thesis/plans/`, so the app and the chapter cannot drift apart.
Planned and running work lives in the workspace SQLite store; when a result is final, the agent drafts its chapter entry for the author to approve.

## Capabilities and Constraints

- Local only, no deploy: the dev server binds to 127.0.0.1 and refuses foreign Host and Origin headers.
- Two views over one card list: a horizontal timeline, and a free board where experiment cards, agent cards, sticky notes and connecting lines can be placed to plan future work.
- The agent reads and writes the board only through `scripts/board.ts` or MCP, and every write passes the same privacy checks.
- Only the author approves a run, with the Approve button on the card; the approval binds to the hash of the spec.
- Never invent facts: a missing owner, dataset or date shows as missing.
- Most numbers in the source are agent-reported and not re-measured; the app keeps that label.

## Operating Context

Supervisor meetings by screen-share, and planning sessions at a desk where the author works with the agent while the board is open.

## Brand Commitments

- Look: plain shadcn/ui (neutral base colour), played straight.
- Quality bar: the shadcn example apps, the Vercel dashboard and Notion.
