<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/lockup-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/lockup-light.svg">
  <img alt="Manuscript" src="docs/assets/lockup-light.svg" height="60">
</picture>

[![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL--3.0-blue.svg)](https://github.com/manuscript-desk/manuscript/blob/main/LICENSE)
[![Local MCP](https://img.shields.io/badge/MCP-127.0.0.1%3A3000%2Fapi%2Fmcp-1f2937.svg)](#connect-your-agent-mcp)
[![Platform: macOS & Next.js](https://img.shields.io/badge/Platform-macOS%20%7C%20Next.js-374151.svg)](#quick-start)

## Turn experiments into papers—in one local, agent-ready workspace.

Map runs, figures, citations, and LaTeX on disk. Plug in Claude Code, Codex, or Cursor over local MCP—you approve every edit.

![Manuscript Experiment Map, local MCP companion, and broadsheet writing desk](docs/assets/hero.png)

Built for industry R&D teams (AI/ML, biotech, pharma, technical engineering) and independent researchers who already run Claude Code, Codex, or Cursor.

---

## Why Manuscript

Research writing is routinely split across a disconnected five-tool stack: notebooks and CSVs for runs, standalone plotting scripts for figures, Zotero for references, Overleaf for LaTeX, and copy-paste into browser AI chats.
Manuscript replaces that five-tool stack with one local Git workspace where experiments, figures, citations, and LaTeX stay wired together on disk.

- **One local Git workspace on disk.**
  Manuscript runs locally on `127.0.0.1` directly against your repository, with no cloud upload, no account sign-in, and no proprietary document format.
- **Zero bundled AI.**
  Manuscript stores zero model API keys, adds zero model billing, and sends zero telemetry.
  It connects over local MCP at `http://127.0.0.1:3000/api/mcp` to the coding agent you already run under your own governance and enterprise contracts.
- **Margin-only redlines and author-gated approvals.**
  Agents propose lint-gated edits (`latexindent`, `chktex`, `cspell`) and experiment specs while you inspect prose and unified diffs in the redline strip, keep or undo changes, and approve every run and restore.
- **Authorship and provenance trail.**
  Pre- and post-edit snapshots, version history restores with automatic safety copies, and local MCP client and tool-call logs separate human decisions from agent proposals.
- **Source-linked citations and figures.**
  BibTeX references, local PDF notes, figure placement with UUID undo tokens, and a shared Figure Style spec (`figures/style.json` and `.mplstyle`) remain inspectable files in your repository.

> **Local-first scope:** Manuscript keeps your files, snapshots, and workspace databases on disk and makes no calls to model providers itself.
> When you connect an external MCP client (such as Claude Code, Codex, or Cursor), any context that client reads through the local MCP server is transmitted by that client to its configured model provider under your client's settings and terms.

---

## Experiment Map

The `/experiments` board keeps the research graph next to the manuscript rather than buried in ad-hoc spreadsheets.
Hypotheses, planned and recorded experiment runs, figure plates, and target manuscript sections sit on one inspectable DAG stored on disk.

![Manuscript Experiment Map linking hypotheses, runs, data, figures, and manuscript sections](docs/assets/experiment-map.png)

- **Planned vs. recorded cards:** Agents can propose planned experiment specs over MCP, while runnable specs require explicit author approval on `/experiments` before runs link against a matching `spec_hash`.
- **Immutable external evidence:** Completed audits and screening runs can be recorded as immutable external cards with metrics, counts, and repository provenance.
- **Privacy and integrity checks:** `experiments_check` validates board schema, node edges, and privacy rules (`counts >= 5`, no subject or session identifiers).

---

## End-to-end flow: Experiment Map → MCP → Redline → Approval

![End-to-end demo from Experiment Map through local MCP to margin redline and author approval](docs/assets/demo.gif)

---

## Workspace views

| Daylight desk | Evening desk |
| --- | --- |
| ![Manuscript broadsheet workspace in light theme](docs/assets/workspace-light.png) | ![Manuscript broadsheet workspace in dark theme](docs/assets/workspace-dark.png) |

---

## How Manuscript compares

| Dimension | Cloud AI writers & Overleaf | Manuscript |
| --- | --- | --- |
| **Hosting location** | Vendor-hosted cloud servers (optional self-hosted server editions where offered) | Local Git repository on your machine, bound to `127.0.0.1` |
| **Bundled AI** | Built-in vendor AI plans or third-party browser extensions | Zero bundled AI; connects to your own Claude Code, Codex, or Cursor over local MCP |
| **Agent write access & redlines** | In-editor generation or manual copy-paste into project files | Local MCP with `latexindent`/`chktex`/`cspell` gates, redline review strip, and author-only keep/undo |
| **Authorship & provenance trail** | Cloud editor revision history and comments | Local Git commits, pre/post-edit snapshots, MCP tool activity logs, and author-only approvals |

---

## Quick start

### Requirements

- **Web desk (macOS and Linux):** Node.js 22+ and npm.
- **LaTeX builds and lint gates:** `latexmk`, `pdflatex`, `biber`, `chktex`, and `latexindent` (`cspell` is installed by `npm ci`).
- **Native macOS shell and sandboxed PDF tools (macOS 14+):** Swift toolchain / Xcode Command Line Tools (`Manuscript.app`, `ManuscriptSigner`, `pdfthumb`, `sandbox-exec`) and `uv` (Python) for the jailed PDF reader (`make pdf-reader`).

### Run the web desk (30 seconds)

```sh
git clone https://github.com/manuscript-desk/manuscript.git
cd manuscript
npm ci
npm run dev
```

Open <http://127.0.0.1:3000>.
The server binds to `127.0.0.1` only and opens the bundled `examples/minimal-thesis` workspace by default.
To open your own repository, pass `MANUSCRIPT_ROOT=/absolute/path/to/your-repo` or pick a workspace from the sidebar.

### Build the native macOS app (`Manuscript.app`)

On macOS 14+, build and install the standalone `Manuscript.app` bundle (bundle ID `org.manuscript.app`):

```sh
make pdf-reader                        # once: installs PyMuPDF for the jailed PDF reader
npm ci
npm run mac                            # installs to ~/Applications/Manuscript.app
```

To install into `/Applications` or serve on a custom port:

```sh
npm run mac -- --dest /Applications
npm run mac -- --port 3005 --dest /Applications
```

Server logs are written to `~/Library/Logs/Manuscript/server.log`.

---

## Connect your agent (MCP)

Start Manuscript (`npm run dev` or `Manuscript.app`), which serves a localhost-only JSON-RPC 2.0 Streamable HTTP MCP endpoint at `http://127.0.0.1:3000/api/mcp` (`POST` only; `GET` returns `405` with `Allow: POST`) and implements SEP-2640 Agent Skills (`io.modelcontextprotocol/skills`).

### Claude Code

```sh
claude mcp add --transport http manuscript http://127.0.0.1:3000/api/mcp
```

### Codex

```sh
codex mcp add manuscript --url http://127.0.0.1:3000/api/mcp
```

### Cursor

Add to `.cursor/mcp.json` in your workspace:

```json
{
  "mcpServers": {
    "manuscript": {
      "url": "http://127.0.0.1:3000/api/mcp"
    }
  }
}
```

### Stdio bridge (any stdio-only MCP client)

For clients that require stdio transport, point them at `npm run mcp` (`node scripts/mcp.ts`) with `MANUSCRIPT_MCP_URL=http://127.0.0.1:3000/api/mcp`.

---

## What's inside

- **Local LaTeX & Markdown writing desk:** Chapter and section Map in `thesis/main.tex` order, paired plan and prose views, syntax-highlighted LaTeX editor, autosave, and local PDF compilation and preview.
- **Experiment Map canvas:** Interactive `/experiments` DAG linking chapter experiments, planned specs, immutable recorded cards, swimlanes, and notes under author-only run approvals.
- **Margin redline strip & version history:** Prose and unified diff hunks against the latest snapshot with one-click **Keep** or **Undo**, named copies, and automatic safety backups before any restore.
- **Authorship & provenance controls:** Local MCP companion panel showing connected clients and recent tool calls, plus author-only gates for keeping edits, restoring versions, and approving runnable experiment specs.
- **PDF, literature & BibTeX workflow:** Reference panel bound to `references/library.bib`, citation picker, sandboxed local PDF text and figure extraction (`make pdf-reader`), and optional opt-in institutional proxy support.
- **Figures & Figure Style:** Magic-byte checked figure uploads, placement and captioning with UUID undo tokens, and shared `figures/style.json` / `figures/style.mplstyle` presets (`nature`, `nature-npg`, `academic-thesis`).
- **Local MCP surface:** **27 tools**, **6 static resources** (plus **2 resource templates**), **4 prompts**, and **5 bundled SEP-2640 skills** (`academic-prose`, `find-papers`, `nature-figures`, `phd-researcher`, `read-paper`).

<details>
<summary>Full MCP reference: 27 tools, 6 static resources, 2 resource templates, 4 prompts, 5 skills</summary>

### Thesis Map & dictionary tools (7)

| Tool | Description |
| --- | --- |
| `thesis_get_map` | Return the full chapter and section outline in `thesis/main.tex` order with states, plan counts, prose word counts, and line ranges. |
| `thesis_get_section` | Read one chapter or section by heading id, including plan items, prose blocks, and optional raw LaTeX. |
| `thesis_read_source` | Read an editable source file under `thesis/**/*.tex` or `references/library.bib` with its content hash version. |
| `thesis_edit_source` | Apply a targeted replacement under `thesis/plans/`, `thesis/prose/`, or `thesis/frontmatter/`, gated by `latexindent`, `chktex`, and `cspell`, then trigger a LaTeX rebuild. |
| `thesis_add_plan_item` | Append a `Have`, `To do`, `Figure`, or `Note` bullet to a section plan under `thesis/plans/`, gated by `latexindent`, `chktex`, and `cspell`. |
| `thesis_get_dictionary` | Read `project-words.txt` and return its accepted domain terms, count, and SHA-256 content version. |
| `thesis_add_dictionary_words` | Append 1 to 50 validated single-token domain terms to `project-words.txt` behind the LaTeX workspace lock. |

### Experiment Map tools (10)

| Tool | Description |
| --- | --- |
| `experiments_get_board` | Read the full Experiment Map (live chapter experiments, lanes, planned and recorded cards, edges, stickies) or inspect one card by id. |
| `experiments_add_card` | Add a planned experiment card and optionally link it after existing nodes, enforcing privacy rules (`counts >= 5`, no subject or session IDs). |
| `experiments_record_external` | Record an already-completed external experiment as an immutable recorded card without weakening the approval gate on runnable cards. |
| `experiments_edit_card` | Update metadata (`title`, `lane`, `question`, `dataset`, `model`) on a planned card. |
| `experiments_set_spec` | Attach a runnable experiment spec to a planned card and clear any prior approval so the author approves the new spec hash on `/experiments`. |
| `experiments_link_run` | Record a launched or completed run on an approved planned card, refusing any mismatched `spec_hash` or count below 5. |
| `experiments_set_status` | Record a verdict status (`open`, `pass`, `fail`, `killed`, `void`, `not-run`) on a planned card; approvals remain author-only in the UI. |
| `experiments_add_note` | Append a short log note to a card or create a sticky note on the Experiment Map board. |
| `experiments_add_lane` | Add an extra swimlane to the Experiment Map board. |
| `experiments_check` | Validate the Experiment Map for schema, integrity, and privacy compliance. |

### Figures & Figure Style tools (8)

| Tool | Description |
| --- | --- |
| `figures_get_library` | Inspect placed figures and tables, unplaced files in `figures/`, wanted plan bullets, and figure problems. |
| `figures_add` | Upload a figure file (up to 8 MB decoded inside a 12 MB request) into `figures/` with magic-byte verification and an undo token. |
| `figures_place` | Place an existing `figures/` file under a heading with a `fig:` or `tab:` label and lint-gated caption, returning an undo token. |
| `figures_move` | Move a placed figure or table from `thesis/plans/` into the matching heading in `thesis/prose/`, returning an undo token. |
| `figures_caption` | Replace the caption of an existing placed figure or table by its `fig:` or `tab:` label, returning an undo token. |
| `figures_undo` | Reverse a prior `figures_add`, `figures_place`, `figures_move`, or `figures_caption` operation using its UUID undo token. |
| `figures_get_style` | Read the Figure Style specification (`figures/style.json`) in JSON, matplotlib `.mplstyle`, Python helper, or summary form. |
| `figures_update_style` | Apply a built-in preset (`nature`, `nature-npg`, `academic-thesis`) or save a validated spec, regenerating `figures/style.json` and `figures/style.mplstyle`. |

### Agent Skills tools (2)

| Tool | Description |
| --- | --- |
| `skills_list` | List every SEP-2640 Agent Skill exposed by Manuscript with frontmatter and SHA-256 file manifests. |
| `skills_get` | Read one Agent Skill manifest and its `SKILL.md` body by skill name or `skill://` URI. |

### Resources, prompts & bundled skills

- **Static resources (6):** `manuscript://thesis/map`, `manuscript://thesis/dictionary`, `manuscript://experiments/board`, `manuscript://figures/library`, `manuscript://figures/style`, `manuscript://figures/style.mplstyle`.
- **Resource templates (2):** `manuscript://thesis/section/{sectionId}`, `skill://manuscript/{skill}/{path}`.
- **Prompts (4):** `draft-section`, `critique-section`, `plan-experiment`, `design-nature-figure`.
- **Bundled SEP-2640 skills (5):** `academic-prose`, `find-papers`, `nature-figures`, `phd-researcher`, `read-paper`.

</details>

<details>
<summary>Environment variables</summary>

| Variable | Purpose |
| --- | --- |
| `MANUSCRIPT_ROOT` | Absolute path to the manuscript workspace folder Manuscript opens. |
| `MANUSCRIPT_DATA_DIR` | Absolute path for app data, including the workspace registry and per-workspace SQLite databases. |
| `MANUSCRIPT_CACHE_DIR` | Absolute path for disposable caches (LaTeX builds, figure previews, scratch files). |
| `MANUSCRIPT_MCP_URL` | Local HTTP endpoint the stdio bridge (`npm run mcp`) forwards to; defaults to `http://127.0.0.1:3000/api/mcp`. |
| `MANUSCRIPT_LIBRARY_PROXY` | Optional opt-in institutional EZproxy host name or `https://` login URL (for example `proxy.library.example`). |
| `MANUSCRIPT_LIBRARY_IDP` | Optional comma-separated institutional identity-provider host names allowed during library sign-in hand-overs. |
| `MANUSCRIPT_WEB_HOSTS` | Optional comma-separated extra host names the research tools may fetch from alongside the built-in scholarly allowlist. |
| `MANUSCRIPT_RESEARCH_CHROME` | Optional absolute path to a Chrome or Chromium executable used for printing cited web pages. |
| `MANUSCRIPT_RESEARCH_PROFILE` | Optional absolute path outside the repository for the isolated research browser profile. |
| `MANUSCRIPT_RESEARCH_HEADLESS` | Set to `1` to run the research browser headlessly. |
| `MANUSCRIPT_BACKUP_DIR` | Set to `off` or an absolute local folder separate from the workspace and app data to override automatic backup location. |
| `MANUSCRIPT_TEX_JAIL` | Internal: set by the agent shell to `scripts/tex-jail.ts` so `pdflatex`, `latexmk`, and `biber` run inside a macOS sandbox with shell escape disabled; do not set manually. |
| `MANUSCRIPT_APP_PROCESS` | Internal: set by the macOS launcher (`mac/serve.ts`) to its own process ID to enable default automatic backup in `Manuscript.app`; do not set manually. |
| `MANUSCRIPT_DESKTOP_SIGNER` | Internal: set by `Manuscript.app` to `1` alongside the private signer file descriptor so the launcher and research browser require `ManuscriptSigner`; do not set manually. |

</details>

---

## Development & verification

```sh
npm run dev          # local dev server on http://127.0.0.1:3000
npm run lint         # ESLint
npm run typecheck    # Next.js route types + tsc --noEmit
npm test             # Vitest unit and UI suite
npm run build        # production Next.js build
make test-mac        # macOS Swift package tests + launcher/build Vitest suite (macOS)
make test-example    # compiles examples/minimal-thesis into a PDF
make test-skills     # read-paper Python/uv tests + verify-manuscript helper tests
make test-lint-tools # real latexindent, chktex, cspell, and pdflatex integration tests
make check           # runs lint, typecheck, test, build, and test-skills
```

Pre-1.0 status: APIs, MCP tool schemas, and on-disk workspace formats may change between minor versions.

---

## Teams & Commercial Edition

Using Manuscript inside an R&D team, biotech or pharma group, or commercial organisation that needs distribution outside AGPL-3.0?
Write to [manuscriptdesk@agentmail.to](mailto:manuscriptdesk@agentmail.to) for:

- Signed and notarised desktop builds for managed workstations.
- Verifiable review and authorship provenance bundles for internal audit and regulatory submissions.
- Commercial team licensing and deployment support.

---

## License, Security & Contributing

- **License:** [GNU Affero General Public License v3.0 (AGPL-3.0-only)](LICENSE).
  Copyright (C) 2026 Raveen Kariyawasam.
- **Security:** Report vulnerabilities privately following [SECURITY.md](SECURITY.md) or email [manuscriptdesk@agentmail.to](mailto:manuscriptdesk@agentmail.to).
- **Contributing:** Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request; release history is tracked in [CHANGELOG.md](CHANGELOG.md).
