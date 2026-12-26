# Changelog

All notable changes to Manuscript are recorded here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project aims to follow [Semantic Versioning](https://semver.org/).

## [0.1.0] - Unreleased

### Added

- First standalone open-source release of Manuscript in a fresh repository history.
- Local-only MCP server for Claude Code, Codex, and Cursor over Streamable HTTP at `/api/mcp` and over stdio via `npm run mcp` (27 tools, 6 static resources, 2 resource templates, 4 prompts, and 5 bundled SEP-2640 skills).
- Editorial broadsheet writing desk with margin redline review strip, version history snapshots, BibTeX reference panel, Figure Style specification, and `/experiments` board.
- Project license: GNU Affero General Public License v3.0 (`AGPL-3.0-only`).
- `CONTRIBUTING.md` and `SECURITY.md`.

### Changed

- Manuscript operates as an MCP-first local companion with zero bundled AI and zero stored model API keys.

### Removed

- The vendored noncommercial sign-in SDK and the built-in chat that depended on it.
