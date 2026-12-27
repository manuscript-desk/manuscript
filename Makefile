NPX := npx --no-install

.PHONY: hygiene lint typecheck test build test-mac test-skills test-skills-biber test-skills-latex test-lint-tools test-example pdf-reader test-pdf-jail pdf-thumb test-pdf-thumb check

hygiene:
	node scripts/check-repo-hygiene.mjs

lint:
	npm run lint

typecheck:
	npm run typecheck

test:
	npm test

build:
	npm run build

test-mac:
	@test "$$(uname)" = Darwin || { echo "make test-mac needs macOS." >&2; exit 1; }
	swift test --package-path mac
	$(NPX) vitest run mac/

test-skills:
	uv run skills/read-paper/tests/test_extract.py
	uv run skills/read-paper/tests/test_fetch.py
	uv run skills/read-paper/tests/test_bib.py
	uv run skills/read-paper/tests/test_text.py
	uv run skills/read-paper/tests/test_bib_biber.py
	uv run skills/read-paper/tests/test_bib_latex.py
	node .agents/skills/verify-manuscript/scripts/test-mac-cleanup.mjs
	node .agents/skills/verify-manuscript/scripts/test-origin-guard.mjs
	node .agents/skills/verify-manuscript/scripts/test-board-workspace.mjs

test-skills-biber:
	uv run skills/read-paper/tests/test_bib_biber.py

test-skills-latex:
	uv run skills/read-paper/tests/test_bib_latex.py

test-lint-tools:
	REQUIRE_LINT_TOOLS=1 REQUIRE_PDFLATEX=1 $(NPX) vitest run \
		src/lib/figures/lint.test.ts \
		src/lib/figures/service.test.ts \
		src/lib/figures/place.test.ts \
		src/lib/latex/dictionary.test.ts \
		src/lib/research/quote-notes.test.ts \
		src/lib/mcp/thesis-ops.test.ts \
		src/lib/thesis/metadata.test.ts \
		src/experiment-map/chapter/parse.test.ts

test-example:
	@tmp=$$(mktemp -d); \
	trap 'rm -rf "$$tmp"' EXIT; \
	cp -R examples/minimal-thesis/. "$$tmp"/; \
	$(MAKE) -C "$$tmp" pdf; \
	test -s "$$tmp/thesis/build/main.pdf"

pdf-reader:
	node --no-warnings scripts/pdf-reader.ts

test-pdf-jail: pdf-reader
	@test "$$(uname)" = Darwin || { echo "make test-pdf-jail needs macOS sandbox-exec." >&2; exit 1; }
	$(NPX) vitest run --maxWorkers=2 --testTimeout=60000 --hookTimeout=60000 \
		src/lib/research/pdf.test.ts \
		src/lib/research/pdf-jail-monitor.test.ts \
		src/lib/research/pdf-reader.test.ts \
		src/lib/research/pdf-acquisition.test.ts

pdf-thumb:
	@test "$$(uname)" = Darwin || { echo "make pdf-thumb needs macOS CoreGraphics." >&2; exit 1; }
	node mac/pdfthumb.ts

test-pdf-thumb: pdf-thumb
	@test "$$(uname)" = Darwin || { echo "make test-pdf-thumb needs macOS sandbox-exec." >&2; exit 1; }
	$(NPX) vitest run --maxWorkers=1 --testTimeout=60000 --hookTimeout=60000 src/lib/figures/preview-mac.test.ts

check:
	$(MAKE) hygiene
	$(MAKE) lint
	$(MAKE) typecheck
	$(MAKE) test
	$(MAKE) build
	$(MAKE) test-skills
