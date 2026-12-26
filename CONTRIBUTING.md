# Contributing to Manuscript

Thanks for helping.
This guide covers what fits the project, how to run it locally, and how pull requests are reviewed.

## Scope

Manuscript is a local-first scholarly writing desk and MCP companion for Claude Code, Codex, and Cursor.
It pairs a local repository desk with lint-gated edits, redline reviews, literature and figure tooling, and an Experiment Map.

Changes should keep these guarantees:

- Manuscript runs on the user's machine and serves only on localhost (`127.0.0.1`).
- No cloud sign-in is required.
- No telemetry or session traces leave the machine by default.
- Users stay in charge of approvals: agents propose, and the author decides.

Please do not add:

- Dependencies under noncommercial or source-available licenses that restrict commercial use.
  Dependencies must be compatible with GNU AGPL-3.0-only.
- Analytics, crash reporting, or other network calls that send user data off the machine unless the user explicitly enables them.
- Private data, credentials, or personal files in code, fixtures, screenshots, or issues.

If you are unsure whether an idea fits, open an issue first at <https://github.com/manuscript-desk/manuscript/issues>.

## Local development

```sh
git clone https://github.com/manuscript-desk/manuscript.git
cd manuscript
npm ci
npm run dev
```

Open <http://127.0.0.1:3000>.

Before you open a pull request, run:

```sh
make check
make test-example
```

On macOS 14+, if your change touches `mac/` or the sandboxed PDF tools, also run:

```sh
make test-mac
make test-pdf-thumb
```

If your change touches the UI or the MCP server, verify it in the running app and include the verification steps in your pull request.

## Licensing

Manuscript is licensed under the [GNU Affero General Public License v3.0 (AGPL-3.0-only)](LICENSE).
By submitting a pull request, you agree that your contribution is licensed under GNU AGPL-3.0-only.

## Pull request bar

- Keep each pull request small and focused on one change.
- Describe what changed, why, and how you checked it.
- Include tests or other verification evidence for behaviour changes.
- Update docs when behaviour, commands, or configuration change.
- Write docs in plain language and cut filler or boilerplate.
- Do not include generated code you cannot explain or license.

## Reporting bugs and proposing features

Open an issue at <https://github.com/manuscript-desk/manuscript/issues>.
For security problems, follow [SECURITY.md](SECURITY.md) instead of opening a public issue.
