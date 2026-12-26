import { adHocStorage, workspace } from "@/lib/workspace";
import { closeExperimentMaps, experimentMap } from "@/experiment-map/server/store";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { appRoot } from "@/lib/app-root";
import { acquireLock, releaseLock } from "@/lib/lock";
import { lintTools, lintToolsMissing, requireLintTools } from "@/lib/figures/test-tools";
import { findCspellDirective, formatDirectiveRefusal } from "@/lib/latex/dictionary";
import { latexWorkspace } from "@/lib/latex/workspace";
import { handleMcpMessage, type McpContext } from "./server";
import { addThesisPlanItem, editThesisSource } from "./thesis-ops";

const exampleThesis = path.join(appRoot(), "examples/minimal-thesis");
const withTools = it.skipIf(!lintTools && !requireLintTools);
const roots: string[] = [];

async function makeThesisFixture(): Promise<{ ctx: McpContext; buildSpy: ReturnType<typeof vi.spyOn> }> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "manuscript-thesis-mcp-"));
  roots.push(root);
  execFileSync("git", ["init", "-q"], { cwd: root });
  await fs.mkdir(path.join(root, "thesis", "plans"), { recursive: true });
  await fs.mkdir(path.join(root, "thesis", "prose"), { recursive: true });
  await fs.mkdir(path.join(root, "references"), { recursive: true });

  for (const name of [".latexindent.yaml", ".chktexrc", "cspell.config.yaml", "project-words.txt"]) {
    await fs.copyFile(path.join(exampleThesis, name), path.join(root, name));
  }

  await fs.writeFile(
    path.join(root, "thesis", "main.tex"),
    "\\pagenumbering{arabic}\n\\include{prose/introduction}\n\\include{prose/unplanned}\n",
    "utf8",
  );
  await fs.writeFile(
    path.join(root, "thesis", "metadata.tex"),
    "\\newcommand{\\thesistitle}{Perovskite Stability Thesis}\n\\newcommand{\\thesissubtitle}{Encapsulation Barriers}\n\\newcommand{\\thesisauthor}{Alex Morgan}\n",
    "utf8",
  );
  await fs.writeFile(path.join(root, "thesis", "preamble.tex"), "\\usepackage{amsmath}\n\\graphicspath{{../figures/}}\n", "utf8");
  await fs.writeFile(
    path.join(root, "references", "library.bib"),
    "@article{demo2024,\n  author = {Demo, A.},\n  title = {Example},\n  year = {2024}\n}\n",
    "utf8",
  );
  await fs.writeFile(
    path.join(root, "thesis", "plans", "introduction.tex"),
    [
      "\\chapter{Introduction}\\label{chap:introduction}",
      "",
      "\\section{Background}\\label{sec:intro-background}",
      "",
      "\\begin{itemize}",
      "  \\item \\textbf{Have:}",
      "        Parent background point.",
      "\\end{itemize}",
      "",
      "\\subsection{Clinical Context}\\label{sec:intro-clinical}",
      "",
      "\\begin{itemize}",
      "  \\item \\textbf{Have:}",
      "        Clinical context point.",
      "\\end{itemize}",
      "",
      "\\subsection{Motivation}\\label{sec:intro-motivation}",
      "",
      "\\begin{itemize}",
      "  \\item \\textbf{Have:}",
      "        Clinical motivation point.",
      "  \\item \\textbf{To do:}",
      "        Add prevalence citation.",
      "\\end{itemize}",
      "% \\end{itemize}",
      "",
      "\\subsection{Empty Section}\\label{sec:intro-empty}",
      "",
    ].join("\n"),
    "utf8",
  );
  await fs.writeFile(
    path.join(root, "thesis", "prose", "introduction.tex"),
    [
      "\\chapter{Introduction}\\label{chap:introduction}",
      "",
      "\\section{Background}\\label{sec:intro-background}",
      "",
      "Photonic affects millions of people worldwide.",
      "Duplicate line.",
      "Duplicate line.",
      "",
      "\\subsection{Motivation}\\label{sec:intro-motivation}",
      "",
      "Early detection improves clinical outcomes.",
      "",
    ].join("\n"),
    "utf8",
  );
  await fs.writeFile(
    path.join(root, "thesis", "prose", "unplanned.tex"),
    "\\chapter{Unplanned}\\label{chap:unplanned}\n\nProse without a plan file.\n",
    "utf8",
  );

  const ws = latexWorkspace(root);
  await ws.started();
  const buildSpy = vi.spyOn(ws, "build").mockImplementation(() => ({
    running: null,
    queued: false,
    last: null,
    shown: null,
  }));
  return { ctx: { root, storage: adHocStorage(root), experiments: experimentMap(workspace({ MANUSCRIPT_ROOT: root })) }, buildSpy };
}

afterEach(async () => {
  closeExperimentMaps();
  vi.restoreAllMocks();
  while (roots.length) {
    const dir = roots.pop()!;
    await latexWorkspace(dir).started();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe("MCP thesis tools and thesis-ops", () => {
  it.runIf(requireLintTools)("has the lint tools that REQUIRE_LINT_TOOLS asks for", () => {
    expect(lintTools, lintToolsMissing).toBe(true);
  });

  it("reads thesis sources via thesis_read_source and section details via manuscript://thesis/section/<id>", async () => {
    const { ctx } = await makeThesisFixture();
    const readRes = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "thesis_read_source", arguments: { path: "thesis/prose/introduction.tex" } },
    });
    expect((readRes?.result as { isError?: boolean }).isError).toBeUndefined();
    const readData = (readRes?.result as { structuredContent: { path: string; text: string; version: string } }).structuredContent;
    const diskBytes = await fs.readFile(path.join(ctx.root, "thesis", "prose", "introduction.tex"));
    expect(readData.path).toBe("thesis/prose/introduction.tex");
    expect(readData.version).toBe(createHash("sha256").update(diskBytes).digest("hex"));

    const secResource = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 2,
      method: "resources/read",
      params: { uri: "manuscript://thesis/section/intro-motivation" },
    });
    const secJson = JSON.parse(
      (secResource?.result as { contents: Array<{ text: string }> }).contents[0].text,
    ) as { title: string; rawPlan: string; rawProse: string };
    expect(secJson.title).toBe("Motivation");
    expect(secJson.rawPlan).toContain("Clinical motivation point.");
    expect(secJson.rawProse).toContain("Early detection improves clinical outcomes.");
  });

  it("matches every cspell directive prefix and ignores non-directives including word-prefixed forms", () => {
    const prefixes = [
      "cspell:",
      "cspell::",
      "spell:",
      "spell::",
      "spellchecker:",
      "spellchecker::",
      "spell-checker:",
      "spell-checker::",
      "cspellchecker:",
      "cspellchecker::",
      "cspell-checker:",
      "cspell-checker::",
      "CSPELL:",
      "CSPELLCHECKER:",
      "LocalWords:",
    ];
    for (const prefix of prefixes) {
      expect(findCspellDirective(`% ${prefix} disable`), prefix).toBe(prefix);
    }

    const ignored = [
      "cspell : disable",
      "cspell\t: disable",
      "cspell\uFF1Adisable",
      "cspell\n:disable",
      "xcspell: disable",
      "_cspell: disable",
      "LocalWords without colon",
      "localwords: lowercase",
      "Ordinary clinical prose about spelling checks.",
    ];
    for (const sample of ignored) {
      expect(findCspellDirective(sample), sample).toBeNull();
    }
  });

  withTools("stays aligned with the installed cspell-lib directive regexes", async () => {
    const regExpFile = path.join(appRoot(), "node_modules", "cspell-lib", "dist", "lib", "Settings", "RegExpPatterns.js");
    const inDocFile = path.join(appRoot(), "node_modules", "cspell-lib", "dist", "lib", "Settings", "InDocSettings.js");
    const [regExpSrc, inDocSrc] = await Promise.all([fs.readFile(regExpFile, "utf8"), fs.readFile(inDocFile, "utf8")]);

    const guardDefs = [
      "regExSpellingGuardBlock",
      "regExSpellingGuardNext",
      "regExSpellingGuardLine",
      "regExIgnoreSpellingDirectives",
    ];
    for (const name of guardDefs) {
      const match = new RegExp(`export const ${name} = /([^\\n]+)/[a-z]*;`).exec(regExpSrc);
      expect(match?.[1], name).toContain("\\bc?spell(?:-?checker)?::?");
    }
    expect(inDocSrc).toMatch(/const regExCSpellInDocDirective = \/\\b\(\?:spell-\?checker\|c\?spell\)::\?\(\.\*\)\/gi;/);
    expect(inDocSrc).toMatch(/\[\/\^LocalWords:\/,/);
  });

  const DIRECTIVE_CASES: ReadonlyArray<readonly [string, string, string]> = [
    ["cspell: comment", "% cspell:disable\nEarly detection improves zzqxwv outcomes.\n% cspell:enable", "cspell:"],
    ["cspell:: double colon", "% cspell::ignore zzqxwv\nEarly detection improves zzqxwv outcomes.", "cspell::"],
    ["spell: comment", "% spell: ignore zzqxwv\nEarly detection improves zzqxwv outcomes.", "spell:"],
    ["spellchecker: comment", "% spellchecker:ignore zzqxwv\nEarly detection improves zzqxwv outcomes.", "spellchecker:"],
    ["spell-checker: comment", "% spell-checker:disable\nEarly detection improves zzqxwv outcomes.", "spell-checker:"],
    ["cspellchecker: comment", "% cspellchecker:disable\nEarly detection improves zzqxwv outcomes.", "cspellchecker:"],
    ["cspell-checker: comment", "% cspell-checker:disable\nEarly detection improves zzqxwv outcomes.", "cspell-checker:"],
    ["same-line cspell-checker:disable-line", "Early detection improves zzqxwv outcomes. % cspell-checker:disable-line", "cspell-checker:"],
    ["upper-case CSPELL:", "% CSPELL:DISABLE\nEarly detection improves zzqxwv outcomes.", "CSPELL:"],
    ["LocalWords: comment", "% LocalWords: zzqxwv\nEarly detection improves zzqxwv outcomes.", "LocalWords:"],
    ["plain-line LocalWords:", "LocalWords: zzqxwv", "LocalWords:"],
    ["plain-line spell:", "spell: ignore zzqxwv", "spell:"],
    ["inside verb", "Use \\verb|cspell:disable| in examples.", "cspell:"],
    ["inside URL", "See https://example.com/spell:check for details.", "spell:"],
    ["directive before newline", "% cspell:\nEarly detection improves clinical outcomes.", "cspell:"],
    ["correctly spelt prose with spellchecker:", "The spellchecker: checks every word cleanly.", "spellchecker:"],
    ["correctly spelt prose with spell:", "The spell: check runs cleanly.", "spell:"],
  ];

  withTools("rejects spellText in strict schema and catches misspelt text", async () => {
    const { ctx, buildSpy } = await makeThesisFixture();
    const prosePath = path.join(ctx.root, "thesis", "prose", "introduction.tex");
    const original = await fs.readFile(prosePath, "utf8");

    const withSpellText = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "thesis_edit_source",
        arguments: {
          path: "thesis/prose/introduction.tex",
          oldText: "Early detection improves clinical outcomes.",
          newText: "Early detection improves missspelt outcomes.",
          spellText: "valid text",
        },
      },
    });
    expect((withSpellText?.result as { isError?: boolean }).isError).toBe(true);
    expect(await fs.readFile(prosePath, "utf8")).toBe(original);

    const misspelt = await editThesisSource(ctx.root, {
      path: "thesis/prose/introduction.tex",
      oldText: "Early detection improves clinical outcomes.",
      newText: "Early detection improves missspelt outcomes.",
    });
    expect(misspelt.ok).toBe(false);
    expect(misspelt.message).toContain("missspelt");
    expect(await fs.readFile(prosePath, "utf8")).toBe(original);
    expect(buildSpy).not.toHaveBeenCalled();
  }, 60_000);

  withTools.each(DIRECTIVE_CASES)(
    "refuses cspell directive grammar (%s) with token-named message in both tools",
    async (_label, payload, expectedToken) => {
      const { ctx, buildSpy } = await makeThesisFixture();
      const prosePath = path.join(ctx.root, "thesis", "prose", "introduction.tex");
      const planPath = path.join(ctx.root, "thesis", "plans", "introduction.tex");
      const originalProse = await fs.readFile(prosePath, "utf8");
      const originalPlan = await fs.readFile(planPath, "utf8");
      const expectedMessage = formatDirectiveRefusal(expectedToken);

      const editRes = await editThesisSource(ctx.root, {
        path: "thesis/prose/introduction.tex",
        oldText: "Early detection improves clinical outcomes.",
        newText: payload,
      });
      expect(editRes.ok).toBe(false);
      expect(editRes.message).toBe(expectedMessage);
      expect(await fs.readFile(prosePath, "utf8")).toBe(originalProse);

      const planRes = await addThesisPlanItem(ctx.root, {
        sectionId: "intro-motivation",
        kind: "note",
        text: payload.replace(/\n/g, " "),
      });
      expect(planRes.ok).toBe(false);
      expect(planRes.message).toBe(expectedMessage);
      expect(await fs.readFile(planPath, "utf8")).toBe(originalPlan);
      expect(buildSpy).not.toHaveBeenCalled();
    },
    60_000,
  );

  withTools(
    "refuses directives joined across two edits or pre-existing on a touched line, and lets non-directives pass to cspell",
    async () => {
      const { ctx } = await makeThesisFixture();
      const prosePath = path.join(ctx.root, "thesis", "prose", "introduction.tex");

      const first = await editThesisSource(ctx.root, {
        path: "thesis/prose/introduction.tex",
        oldText: "Photonic affects",
        newText: "cspell",
      });
      expect(first.ok).toBe(true);
      const afterFirst = await fs.readFile(prosePath, "utf8");

      const second = await editThesisSource(ctx.root, {
        path: "thesis/prose/introduction.tex",
        oldText: " millions of people worldwide.",
        newText: ":disable zzqxwv outcomes.",
      });
      expect(second.ok).toBe(false);
      expect(second.message).toBe(formatDirectiveRefusal("cspell:", true));
      expect(await fs.readFile(prosePath, "utf8")).toBe(afterFirst);

      const splitStart = await editThesisSource(ctx.root, {
        path: "thesis/prose/introduction.tex",
        oldText: "cspell millions of people worldwide.",
        newText: "A s test.",
      });
      expect(splitStart.ok).toBe(true);
      const afterSplitStart = await fs.readFile(prosePath, "utf8");
      const joinedSpell = await editThesisSource(ctx.root, {
        path: "thesis/prose/introduction.tex",
        oldText: " test.",
        newText: "pell:disable zzqxwv",
      });
      expect(joinedSpell.ok).toBe(false);
      expect(joinedSpell.message).toBe(formatDirectiveRefusal("spell:", true));
      expect(await fs.readFile(prosePath, "utf8")).toBe(afterSplitStart);

      const existingFixture = await fs.readFile(prosePath, "utf8");
      const withExistingDirective = existingFixture.replace(
        "Early detection improves clinical outcomes.",
        "% Early detection improves clinical outcomes. cspell:disable-line",
      );
      await fs.writeFile(prosePath, withExistingDirective, "utf8");

      const touchedExisting = await editThesisSource(ctx.root, {
        path: "thesis/prose/introduction.tex",
        oldText: "Early detection improves",
        newText: "Early zzqxwv improves",
      });
      expect(touchedExisting.ok).toBe(false);
      expect(touchedExisting.message).toBe(formatDirectiveRefusal("cspell:", true));
      expect(await fs.readFile(prosePath, "utf8")).toBe(withExistingDirective);

      await fs.writeFile(prosePath, existingFixture, "utf8");
      const spacedColonMisspelt = await editThesisSource(ctx.root, {
        path: "thesis/prose/introduction.tex",
        oldText: "Early detection improves clinical outcomes.",
        newText: "% cspell : disable\nEarly detection improves zzqxwv outcomes.",
      });
      expect(spacedColonMisspelt.ok).toBe(false);
      expect(spacedColonMisspelt.message).toContain("zzqxwv");

      const newlineBeforeColon = await editThesisSource(ctx.root, {
        path: "thesis/prose/introduction.tex",
        oldText: "Early detection improves clinical outcomes.",
        newText: "% cspell\n% :disable\nEarly detection improves zzqxwv outcomes.",
      });
      expect(newlineBeforeColon.ok).toBe(false);
      expect(newlineBeforeColon.message).toContain("zzqxwv");

      const cleanNonDirectives = await editThesisSource(ctx.root, {
        path: "thesis/prose/introduction.tex",
        oldText: "Early detection improves clinical outcomes.",
        newText: "% cspell : note\n% LocalWords check\nEarly detection improves clinical outcomes.",
      });
      expect(cleanNonDirectives.ok).toBe(true);
    },
    60_000,
  );

  withTools(
    "allows clean edits and plan additions when a cspell directive exists only on an untouched distant line",
    async () => {
      const { ctx } = await makeThesisFixture();
      const prosePath = path.join(ctx.root, "thesis", "prose", "introduction.tex");
      const planPath = path.join(ctx.root, "thesis", "plans", "introduction.tex");

      const untouchedProseDirective = (await fs.readFile(prosePath, "utf8")).replace(
        "Photonic affects millions of people worldwide.",
        "% cspell:disable-line\nPhotonic affects millions of people worldwide.",
      );
      expect(untouchedProseDirective).toContain("cspell:disable-line");
      await fs.writeFile(prosePath, untouchedProseDirective, "utf8");

      const distantEdit = await editThesisSource(ctx.root, {
        path: "thesis/prose/introduction.tex",
        oldText: "Early detection improves clinical outcomes.",
        newText: "Prompt detection improves clinical outcomes.",
      });
      expect(distantEdit).toMatchObject({ ok: true, changed: true });

      const planWithDistantDirective = (await fs.readFile(planPath, "utf8")).replace(
        "\\subsection{Clinical Context}\\label{sec:intro-clinical}\n",
        "\\subsection{Clinical Context}\\label{sec:intro-clinical}\n% cspell:disable-line\n",
      );
      expect(planWithDistantDirective).toContain("cspell:disable-line");
      await fs.writeFile(planPath, planWithDistantDirective, "utf8");

      const distantPlanAdd = await addThesisPlanItem(ctx.root, {
        sectionId: "intro-motivation",
        kind: "note",
        text: "Clean note added away from distant directive.",
      });
      expect(distantPlanAdd).toMatchObject({ ok: true, changed: true });
    },
    60_000,
  );

  withTools("applies valid thesis_edit_source edits and triggers build only when changed", async () => {
    const { ctx, buildSpy } = await makeThesisFixture();
    const prosePath = path.join(ctx.root, "thesis", "prose", "introduction.tex");

    const noOp = await editThesisSource(ctx.root, {
      path: "thesis/prose/introduction.tex",
      oldText: "Early detection improves clinical outcomes.",
      newText: "Early detection improves clinical outcomes.",
    });
    expect(noOp.ok).toBe(true);
    expect(noOp.changed).toBe(false);
    expect(buildSpy).not.toHaveBeenCalled();

    const edited = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: {
        name: "thesis_edit_source",
        arguments: {
          path: "thesis/prose/introduction.tex",
          oldText: "Early detection improves clinical outcomes.",
          newText: "Prompt detection improves clinical outcomes.",
        },
      },
    });
    expect((edited?.result as { isError?: boolean }).isError).toBeUndefined();
    const updated = await fs.readFile(prosePath, "utf8");
    expect(updated).toContain("Prompt detection improves clinical outcomes.");
    expect(buildSpy).toHaveBeenCalledTimes(1);
  }, 60_000);

  withTools("refuses missing/ambiguous oldText, chktex error, traversal, symlinks, preamble.tex and held lock", async () => {
    const { ctx, buildSpy } = await makeThesisFixture();
    const prosePath = path.join(ctx.root, "thesis", "prose", "introduction.tex");
    const preamblePath = path.join(ctx.root, "thesis", "preamble.tex");
    const originalProse = await fs.readFile(prosePath, "utf8");
    const originalPreamble = await fs.readFile(preamblePath, "utf8");

    const notFound = await editThesisSource(ctx.root, {
      path: "thesis/prose/introduction.tex",
      oldText: "Text that is absent.",
      newText: "Replacement.",
    });
    expect(notFound.ok).toBe(false);
    expect(notFound.message).toMatch(/not found/i);

    const ambiguous = await editThesisSource(ctx.root, {
      path: "thesis/prose/introduction.tex",
      oldText: "Duplicate line.",
      newText: "Single line.",
    });
    expect(ambiguous.ok).toBe(false);
    expect(ambiguous.message).toMatch(/more than once/i);

    const badChktex = await editThesisSource(ctx.root, {
      path: "thesis/prose/introduction.tex",
      oldText: "Early detection improves clinical outcomes.",
      newText: "Early {detection improves clinical outcomes.",
    });
    expect(badChktex.ok).toBe(false);
    expect(badChktex.message).toMatch(/chktex/i);

    const traversal = await editThesisSource(ctx.root, {
      path: "thesis/prose/../preamble.tex",
      oldText: "\\usepackage{amsmath}",
      newText: "\\usepackage{amssymb}",
    });
    expect(traversal.ok).toBe(false);

    const preamble = await editThesisSource(ctx.root, {
      path: "thesis/preamble.tex",
      oldText: "\\usepackage{amsmath}",
      newText: "\\usepackage{amssymb}",
    });
    expect(preamble.ok).toBe(false);
    expect(await fs.readFile(preamblePath, "utf8")).toBe(originalPreamble);

    const outside = path.join(ctx.root, "outside.tex");
    await fs.writeFile(outside, "Outside line.\n", "utf8");
    await fs.symlink(outside, path.join(ctx.root, "thesis", "prose", "linked.tex"));
    await expect(
      editThesisSource(ctx.root, {
        path: "thesis/prose/linked.tex",
        oldText: "Outside line.",
        newText: "Changed.",
      }),
    ).rejects.toThrow();
    expect(await fs.readFile(outside, "utf8")).toBe("Outside line.\n");

    await acquireLock(ctx.root, { runId: "run-thesis-held", sectionId: "sec:intro-motivation" });
    try {
      const held = await editThesisSource(ctx.root, {
        path: "thesis/prose/introduction.tex",
        oldText: "Early detection improves clinical outcomes.",
        newText: "Prompt detection improves clinical outcomes.",
      });
      expect(held.ok).toBe(false);
      expect(held.message).toMatch(/write is in progress/i);
    } finally {
      await releaseLock(ctx.root, "run-thesis-held");
    }

    expect(await fs.readFile(prosePath, "utf8")).toBe(originalProse);
    expect(buildSpy).not.toHaveBeenCalled();
  }, 60_000);

  withTools(
    "places plan items into chapter, parent, leaf, empty section and ignores commented \\end{itemize} via MCP tool",
    async () => {
      const { ctx } = await makeThesisFixture();
      const planPath = path.join(ctx.root, "thesis", "plans", "introduction.tex");

      const chapterAdd = await addThesisPlanItem(ctx.root, {
        sectionId: "introduction",
        kind: "note",
        text: "Chapter-level note belongs before Background.",
      });
      expect(chapterAdd).toMatchObject({ ok: true });
      let planText = await fs.readFile(planPath, "utf8");
      expect(planText.indexOf("Chapter-level note belongs before Background.")).toBeGreaterThan(-1);
      expect(planText.indexOf("Chapter-level note belongs before Background.")).toBeLessThan(
        planText.indexOf("\\section{Background}"),
      );

      const parentAdd = await addThesisPlanItem(ctx.root, {
        sectionId: "intro-background",
        kind: "todo",
        text: "Parent section item belongs before Clinical Context.",
      });
      expect(parentAdd.ok).toBe(true);
      planText = await fs.readFile(planPath, "utf8");
      expect(planText.indexOf("Parent section item belongs before Clinical Context.")).toBeGreaterThan(
        planText.indexOf("\\section{Background}"),
      );
      expect(planText.indexOf("Parent section item belongs before Clinical Context.")).toBeLessThan(
        planText.indexOf("\\subsection{Clinical Context}"),
      );

      const leafAdd = await handleMcpMessage(ctx, {
        jsonrpc: "2.0",
        id: 20,
        method: "tools/call",
        params: {
          name: "thesis_add_plan_item",
          arguments: { sectionId: "intro-motivation", kind: "have", text: "Leaf motivation point." },
        },
      });
      expect((leafAdd?.result as { isError?: boolean }).isError).toBeUndefined();
      planText = await fs.readFile(planPath, "utf8");
      expect(planText.indexOf("Leaf motivation point.")).toBeGreaterThan(planText.indexOf("\\subsection{Motivation}"));
      expect(planText.indexOf("Leaf motivation point.")).toBeLessThan(planText.indexOf("% \\end{itemize}"));

      const emptyAdd = await addThesisPlanItem(ctx.root, {
        sectionId: "intro-empty",
        kind: "todo",
        text: "First bullet for empty section.",
      });
      expect(emptyAdd.ok).toBe(true);
      planText = await fs.readFile(planPath, "utf8");
      expect(planText.indexOf("First bullet for empty section.")).toBeGreaterThan(
        planText.indexOf("\\subsection{Empty Section}"),
      );

      const badSpell = await addThesisPlanItem(ctx.root, {
        sectionId: "intro-motivation",
        kind: "todo",
        text: "Fix missspelt word.",
      });
      expect(badSpell.ok).toBe(false);
      expect(badSpell.message).toContain("missspelt");
    },
    60_000,
  );

  withTools(
    "re-reads live plan positions inside the lock, serializes concurrent adds and refuses held lock and bad inputs",
    async () => {
      const { ctx } = await makeThesisFixture();
      const planPath = path.join(ctx.root, "thesis", "plans", "introduction.tex");

      const unknown = await addThesisPlanItem(ctx.root, {
        sectionId: "no-such-section",
        kind: "note",
        text: "Unknown target.",
      });
      expect(unknown.ok).toBe(false);
      expect(unknown.message).toMatch(/not found/i);

      const noPlan = await addThesisPlanItem(ctx.root, {
        sectionId: "unplanned",
        kind: "note",
        text: "No plan file.",
      });
      expect(noPlan.ok).toBe(false);
      expect(noPlan.message).toMatch(/no plan file/i);

      const emptyText = await addThesisPlanItem(ctx.root, {
        sectionId: "intro-motivation",
        kind: "note",
        text: "   \n  ",
      });
      expect(emptyText.ok).toBe(false);
      expect(emptyText.message).toMatch(/non-empty/i);

      const beforeHeld = await fs.readFile(planPath, "utf8");
      await acquireLock(ctx.root, { runId: "run-plan-held", sectionId: "sec:intro-motivation" });
      try {
        const held = await addThesisPlanItem(ctx.root, {
          sectionId: "intro-motivation",
          kind: "note",
          text: "Blocked while run lock is active.",
        });
        expect(held.ok).toBe(false);
        expect(held.message).toMatch(/write is in progress/i);
        expect(await fs.readFile(planPath, "utf8")).toBe(beforeHeld);
      } finally {
        await releaseLock(ctx.root, "run-plan-held");
      }

      const ws = latexWorkspace(ctx.root);
      const realAuthorWrite = ws.authorWrite.bind(ws);
      let shifted = false;
      const writeSpy = vi.spyOn(ws, "authorWrite").mockImplementation(async (label, fn) => {
        if (!shifted) {
          shifted = true;
          const disk = await fs.readFile(planPath, "utf8");
          const inserted = [
            "\\chapter{Introduction}\\label{chap:introduction}",
            "",
            "\\section{Inserted Early}\\label{sec:intro-early}",
            "",
            "\\begin{itemize}",
            "  \\item \\textbf{Have:}",
            "        Inserted line one.",
            "  \\item \\textbf{Have:}",
            "        Inserted line two.",
            "  \\item \\textbf{Have:}",
            "        Inserted line three.",
            "\\end{itemize}",
            "",
          ].join("\n");
          await fs.writeFile(
            planPath,
            disk.replace("\\chapter{Introduction}\\label{chap:introduction}\n", inserted),
            "utf8",
          );
        }
        return realAuthorWrite(label, fn);
      });

      const shiftedAdd = await addThesisPlanItem(ctx.root, {
        sectionId: "intro-background",
        kind: "note",
        text: "Placed inside Background after concurrent shift.",
      });
      writeSpy.mockRestore();
      expect(shiftedAdd.ok).toBe(true);
      let planText = await fs.readFile(planPath, "utf8");
      const bgIdx = planText.indexOf("\\section{Background}");
      const clinIdx = planText.indexOf("\\subsection{Clinical Context}");
      const placedIdx = planText.indexOf("Placed inside Background after concurrent shift.");
      expect(placedIdx).toBeGreaterThan(bgIdx);
      expect(placedIdx).toBeLessThan(clinIdx);

      const [r1, r2, r3] = await Promise.all([
        addThesisPlanItem(ctx.root, { sectionId: "introduction", kind: "note", text: "Concurrent chapter bullet." }),
        addThesisPlanItem(ctx.root, { sectionId: "intro-background", kind: "have", text: "Concurrent background bullet." }),
        addThesisPlanItem(ctx.root, { sectionId: "intro-motivation", kind: "todo", text: "Concurrent motivation bullet." }),
      ]);
      expect(r1.ok).toBe(true);
      expect(r2.ok).toBe(true);
      expect(r3.ok).toBe(true);
      planText = await fs.readFile(planPath, "utf8");
      expect(planText.indexOf("Concurrent chapter bullet.")).toBeLessThan(planText.indexOf("\\section{Inserted Early}"));
      expect(planText.indexOf("Concurrent background bullet.")).toBeGreaterThan(planText.indexOf("\\section{Background}"));
      expect(planText.indexOf("Concurrent background bullet.")).toBeLessThan(
        planText.indexOf("\\subsection{Clinical Context}"),
      );
      expect(planText.indexOf("Concurrent motivation bullet.")).toBeGreaterThan(planText.indexOf("\\subsection{Motivation}"));
    },
    90_000,
  );

  withTools("unlocks figures_place and thesis_edit_source after thesis_add_dictionary_words with real lint tools", async () => {
    const { ctx } = await makeThesisFixture();
    await fs.mkdir(path.join(ctx.root, "figures"), { recursive: true });
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
    const term = "Zorflimnark";

    const addFig = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 30,
      method: "tools/call",
      params: { name: "figures_add", arguments: { name: "dict-demo.png", data: pngBytes.toString("base64") } },
    });
    expect((addFig?.result as { isError?: boolean }).isError).toBeUndefined();

    const rejectedPlace = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 31,
      method: "tools/call",
      params: {
        name: "figures_place",
        arguments: {
          file: "dict-demo.png",
          heading: "sec:intro-motivation",
          into: "plan",
          kind: "figure",
          caption: `Plot showing ${term} performance.`,
          label: "fig:dict-demo",
        },
      },
    });
    expect((rejectedPlace?.result as { isError?: boolean }).isError).toBe(true);
    expect((rejectedPlace?.result as { content: Array<{ text: string }> }).content[0].text).toContain(term);

    const addWord = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 32,
      method: "tools/call",
      params: { name: "thesis_add_dictionary_words", arguments: { words: [term] } },
    });
    expect((addWord?.result as { isError?: boolean }).isError).toBeUndefined();

    const acceptedPlace = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 33,
      method: "tools/call",
      params: {
        name: "figures_place",
        arguments: {
          file: "dict-demo.png",
          heading: "sec:intro-motivation",
          into: "plan",
          kind: "figure",
          caption: `Plot showing ${term} performance.`,
          label: "fig:dict-demo",
        },
      },
    });
    expect((acceptedPlace?.result as { isError?: boolean }).isError).toBeUndefined();

    const acceptedEdit = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 34,
      method: "tools/call",
      params: {
        name: "thesis_edit_source",
        arguments: {
          path: "thesis/prose/introduction.tex",
          oldText: "Early detection improves clinical outcomes.",
          newText: `Early ${term} detection improves clinical outcomes.`,
        },
      },
    });
    expect((acceptedEdit?.result as { isError?: boolean }).isError).toBeUndefined();
  }, 90_000);
});
