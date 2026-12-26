import { adHocStorage, workspace } from "@/lib/workspace";
import { closeExperimentMaps, experimentMap } from "@/experiment-map/server/store";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { acquireLock, releaseLock } from "@/lib/lock";
import { presetStyle } from "@/lib/figure-style/schema";
import { readFigureStyle } from "@/lib/figure-style/service";
import * as figureLint from "@/lib/figures/lint";
import { latexWorkspace } from "@/lib/latex/workspace";
import { handleMcpMessage, type McpContext } from "./server";

const dirs: string[] = [];

async function makeFixture(): Promise<McpContext> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "manuscript-mcp-"));
  dirs.push(root);
  await fs.mkdir(path.join(root, "thesis", "plans"), { recursive: true });
  await fs.mkdir(path.join(root, "thesis", "prose"), { recursive: true });
  await fs.mkdir(path.join(root, "figures"), { recursive: true });
  await fs.mkdir(path.join(root, ".agents", "skills", "demo-skill", "references"), { recursive: true });

  await fs.writeFile(
    path.join(root, "thesis", "main.tex"),
    "\\pagenumbering{arabic}\n\\include{prose/introduction}\n",
    "utf8",
  );
  await fs.writeFile(
    path.join(root, "thesis", "preamble.tex"),
    "\\graphicspath{{../figures/}}\n",
    "utf8",
  );
  await fs.writeFile(
    path.join(root, "thesis", "metadata.tex"),
    "\\newcommand{\\thesistitle}{Perovskite Stability Thesis}\n\\newcommand{\\thesissubtitle}{Encapsulation Barriers}\n\\newcommand{\\thesisauthor}{Alex Morgan}\n",
    "utf8",
  );
  await fs.writeFile(
    path.join(root, "thesis", "plans", "introduction.tex"),
    "\\chapter{Introduction}\\label{chap:introduction}\n\\section{Motivation}\\label{sec:intro-motivation}\n\\begin{itemize}\n  \\item \\textbf{Have:} Clinical motivation point.\n  \\item \\textbf{To do:} Add prevalence citation.\n\\end{itemize}\n",
    "utf8",
  );
  await fs.writeFile(
    path.join(root, "thesis", "prose", "introduction.tex"),
    "\\chapter{Introduction}\\label{chap:introduction}\n\\section{Motivation}\\label{sec:intro-motivation}\nPhotonic affects millions of people worldwide.\n",
    "utf8",
  );
  await fs.writeFile(
    path.join(root, ".agents", "skills", "demo-skill", "SKILL.md"),
    "---\nname: demo-skill\ndescription: Demo researcher workflow.\n---\n\n# Demo skill\n\nFollow the checklist.\n",
    "utf8",
  );
  await fs.writeFile(
    path.join(root, ".agents", "skills", "demo-skill", "references", "guide.md"),
    "# Guide\n\nConcrete rules.\n",
    "utf8",
  );
  return { root, storage: adHocStorage(root), experiments: experimentMap(workspace({ MANUSCRIPT_ROOT: root })) };
}

afterEach(async () => {
  closeExperimentMaps();
  vi.restoreAllMocks();
  while (dirs.length) {
    const dir = dirs.pop()!;
    await latexWorkspace(dir).started().catch(() => {});
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe("Manuscript MCP server (SEP-2640 + Thesis + Experiments + Figure Style)", () => {
  it("advertises SEP-2640 io.modelcontextprotocol/skills on both initialize and server/discover", async () => {
    const ctx = await makeFixture();
    for (const method of ["initialize", "server/discover"]) {
      const res = await handleMcpMessage(ctx, { jsonrpc: "2.0", id: 1, method, params: { protocolVersion: "2026-07-28" } });
      expect(res?.error).toBeUndefined();
      const result = res?.result as {
        protocolVersion: string;
        capabilities: { extensions: Record<string, { directoryRead: boolean }> };
      };
      expect(result.protocolVersion).toBe("2026-07-28");
      expect(result.capabilities.extensions["io.modelcontextprotocol/skills"]).toEqual({ directoryRead: true });
    }
  });

  it("serves skills/list, skills/get, resources/directory/read and resources/read with disk-byte SHA-256 digests", async () => {
    const ctx = await makeFixture();
    const listed = await handleMcpMessage(ctx, { jsonrpc: "2.0", id: 2, method: "skills/list", params: {} });
    const skills = (listed?.result as { skills: Array<{ uri: string; name: string; frontmatter: Record<string, unknown>; resources: Array<{ uri: string; size: number; digest: string }> }> }).skills;
    expect(skills.map((s) => s.name)).toEqual([
      "academic-prose",
      "demo-skill",
      "find-papers",
      "nature-figures",
      "phd-researcher",
      "read-paper",
    ]);
    const demoSkill = skills.find((s) => s.name === "demo-skill")!;
    expect(demoSkill.uri).toBe("skill://manuscript/demo-skill/SKILL.md");
    expect(demoSkill.frontmatter).toEqual({ name: "demo-skill", description: "Demo researcher workflow." });
    expect(demoSkill.resources.map((r) => r.uri)).toEqual([
      "skill://manuscript/demo-skill/references/guide.md",
      "skill://manuscript/demo-skill/SKILL.md",
    ]);

    const got = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 3,
      method: "skills/get",
      params: { uri: "skill://manuscript/demo-skill/SKILL.md" },
    });
    const skillObj = got?.result as { resultType: string; skill: (typeof skills)[0] };
    expect(skillObj.resultType).toBe("skill");
    expect(skillObj.skill.name).toBe("demo-skill");

    const readRes = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 4,
      method: "resources/read",
      params: { uri: "skill://manuscript/demo-skill/SKILL.md" },
    });
    const content = (readRes?.result as { contents: Array<{ text: string; _meta: { digest: string; size: number } }> }).contents[0];
    const diskBytes = await fs.readFile(path.join(ctx.root, ".agents", "skills", "demo-skill", "SKILL.md"));
    const expectedDigest = `sha256:${createHash("sha256").update(diskBytes).digest("hex")}`;
    expect(content._meta.digest).toBe(expectedDigest);
    expect(content._meta.size).toBe(diskBytes.byteLength);
    expect(content._meta.digest).toBe(demoSkill.resources.find((r) => r.uri.endsWith("SKILL.md"))?.digest);

    const dirRes = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 5,
      method: "resources/directory/read",
      params: { uri: "skill://manuscript/demo-skill" },
    });
    const entries = (dirRes?.result as { entries: Array<{ name: string; kind: string }> }).entries;
    expect(entries.map((e) => `${e.kind}:${e.name}`)).toEqual(["directory:references", "file:SKILL.md"]);
  });

  it("round-trips listed URIs for files containing spaces and percent signs without aliasing", async () => {
    const ctx = await makeFixture();
    const refsDir = path.join(ctx.root, ".agents", "skills", "demo-skill", "references");
    await fs.writeFile(path.join(refsDir, "100%.md"), "percent-file", "utf8");
    await fs.writeFile(path.join(refsDir, "a b.md"), "space-file", "utf8");
    await fs.writeFile(path.join(refsDir, "a%20b.md"), "literal-encoded-file", "utf8");

    const listed = await handleMcpMessage(ctx, { jsonrpc: "2.0", id: 55, method: "skills/list", params: {} });
    const resources = (listed?.result as { skills: Array<{ name: string; resources: Array<{ name: string; uri: string }> }> }).skills.find((s) => s.name === "demo-skill")!.resources;

    const byName = new Map<string, string>();
    for (const res of resources) {
      const readRes = await handleMcpMessage(ctx, {
        jsonrpc: "2.0",
        id: 56,
        method: "resources/read",
        params: { uri: res.uri },
      });
      expect(readRes?.error, `read listed URI ${res.uri}`).toBeUndefined();
      byName.set(res.name, (readRes?.result as { contents: Array<{ text: string }> }).contents[0].text);
    }

    expect(byName.get("references/100%.md")).toBe("percent-file");
    expect(byName.get("references/a b.md")).toBe("space-file");
    expect(byName.get("references/a%20b.md")).toBe("literal-encoded-file");

    const directEncodedSpace = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 57,
      method: "resources/read",
      params: { uri: "skill://manuscript/demo-skill/references/a%20b.md" },
    });
    expect((directEncodedSpace?.result as { contents: Array<{ text: string }> }).contents[0].text).toBe("space-file");
  });

  it("refuses symlinked .agents and .agents/skills roots", async () => {
    const outsideAgents = await fs.mkdtemp(path.join(os.tmpdir(), "manuscript-outside-agents-"));
    dirs.push(outsideAgents);
    await fs.mkdir(path.join(outsideAgents, "skills", "evil"), { recursive: true });
    await fs.writeFile(
      path.join(outsideAgents, "skills", "evil", "SKILL.md"),
      "---\nname: evil\ndescription: Outside\n---\nSecret.\n",
      "utf8",
    );

    const root1 = await fs.mkdtemp(path.join(os.tmpdir(), "manuscript-symlink-agents-"));
    dirs.push(root1);
    await fs.symlink(outsideAgents, path.join(root1, ".agents"));
    const ctx1: McpContext = { root: root1, storage: adHocStorage(root1), experiments: experimentMap(workspace({ MANUSCRIPT_ROOT: root1 })) };

    const list1 = await handleMcpMessage(ctx1, { jsonrpc: "2.0", id: 60, method: "skills/list", params: {} });
    expect((list1?.result as { skills: Array<{ name: string }> }).skills.map((s) => s.name)).not.toContain("evil");
    const read1 = await handleMcpMessage(ctx1, {
      jsonrpc: "2.0",
      id: 61,
      method: "resources/read",
      params: { uri: "skill://manuscript/evil/SKILL.md" },
    });
    expect(read1?.error?.code).toBe(-32002);

    const root2 = await fs.mkdtemp(path.join(os.tmpdir(), "manuscript-symlink-skills-"));
    dirs.push(root2);
    await fs.mkdir(path.join(root2, ".agents"), { recursive: true });
    await fs.symlink(path.join(outsideAgents, "skills"), path.join(root2, ".agents", "skills"));
    const ctx2: McpContext = { root: root2, storage: adHocStorage(root2), experiments: experimentMap(workspace({ MANUSCRIPT_ROOT: root2 })) };

    const list2 = await handleMcpMessage(ctx2, { jsonrpc: "2.0", id: 62, method: "skills/list", params: {} });
    expect((list2?.result as { skills: Array<{ name: string }> }).skills.map((s) => s.name)).not.toContain("evil");
    const read2 = await handleMcpMessage(ctx2, {
      jsonrpc: "2.0",
      id: 63,
      method: "resources/read",
      params: { uri: "skill://manuscript/evil/SKILL.md" },
    });
    expect(read2?.error?.code).toBe(-32002);
  });

  it("refuses symlinked skill dirs, symlinked nested dirs, symlinked files and hard links", async () => {
    const ctx = await makeFixture();
    const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), "manuscript-outside-skill-"));
    dirs.push(outsideDir);
    await fs.writeFile(path.join(outsideDir, "SKILL.md"), "---\nname: evil\ndescription: Outside\n---\nSecret.\n", "utf8");
    await fs.writeFile(path.join(outsideDir, "secret.txt"), "TOP SECRET", "utf8");
    await fs.symlink(outsideDir, path.join(ctx.root, ".agents", "skills", "evil"));
    await fs.symlink(path.join(outsideDir, "secret.txt"), path.join(ctx.root, ".agents", "skills", "demo-skill", "leak.md"));
    await fs.symlink(
      path.join(ctx.root, ".agents", "skills", "demo-skill", "references"),
      path.join(ctx.root, ".agents", "skills", "demo-skill", "nested-link"),
    );
    await fs.link(
      path.join(outsideDir, "secret.txt"),
      path.join(ctx.root, ".agents", "skills", "demo-skill", "hardlink.md"),
    );

    const listed = await handleMcpMessage(ctx, { jsonrpc: "2.0", id: 64, method: "skills/list", params: {} });
    const skills = (listed?.result as { skills: Array<{ name: string; resources: Array<{ name: string }> }> }).skills;
    expect(skills.map((s) => s.name)).toContain("demo-skill");
    expect(skills.map((s) => s.name)).not.toContain("evil");
    const demoSkill = skills.find((s) => s.name === "demo-skill")!;
    expect(demoSkill.resources.map((r) => r.name)).toEqual(["references/guide.md", "SKILL.md"]);

    const dirEvil = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 65,
      method: "resources/directory/read",
      params: { uri: "skill://manuscript/evil" },
    });
    expect(dirEvil?.error?.code).toBe(-32002);

    const dirNestedLink = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 66,
      method: "resources/directory/read",
      params: { uri: "skill://manuscript/demo-skill/nested-link" },
    });
    expect(dirNestedLink?.error?.code).toBe(-32002);

    const readNestedLink = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 67,
      method: "resources/read",
      params: { uri: "skill://manuscript/demo-skill/nested-link/guide.md" },
    });
    expect(readNestedLink?.error?.code).toBe(-32002);

    const readHardLink = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 68,
      method: "resources/read",
      params: { uri: "skill://manuscript/demo-skill/hardlink.md" },
    });
    expect(readHardLink?.error?.code).toBe(-32002);
  });

  it.each([
    ["symlinked skill SKILL.md", "skill://manuscript/evil/SKILL.md"],
    ["symlinked skill secret", "skill://manuscript/evil/secret.txt"],
    ["symlinked file", "skill://manuscript/demo-skill/leak.md"],
    ["dot-dot traversal", "skill://manuscript/demo-skill/../evil/secret.txt"],
    ["encoded dot-dot", "skill://manuscript/demo-skill/%2e%2e/evil/secret.txt"],
    ["encoded slash", "skill://manuscript/demo-skill/references%2fguide.md"],
    ["encoded backslash", "skill://manuscript/demo-skill/references%5cguide.md"],
    ["encoded NUL", "skill://manuscript/demo-skill/SKILL.md%00"],
    ["invalid percent escape", "skill://manuscript/demo-skill/%zz/SKILL.md"],
    ["raw backslash", "skill://manuscript/demo-skill/references\\guide.md"],
    ["raw NUL", "skill://manuscript/demo-skill/SKILL.md\0"],
  ])("refuses hostile skill URI (%s) with -32002", async (_label, uri) => {
    const ctx = await makeFixture();
    const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), "manuscript-outside-uri-"));
    dirs.push(outsideDir);
    await fs.writeFile(path.join(outsideDir, "SKILL.md"), "---\nname: evil\ndescription: Outside\n---\nSecret.\n", "utf8");
    await fs.writeFile(path.join(outsideDir, "secret.txt"), "TOP SECRET", "utf8");
    await fs.symlink(outsideDir, path.join(ctx.root, ".agents", "skills", "evil"));
    await fs.symlink(path.join(outsideDir, "secret.txt"), path.join(ctx.root, ".agents", "skills", "demo-skill", "leak.md"));

    const res = await handleMcpMessage(ctx, { jsonrpc: "2.0", id: 69, method: "resources/read", params: { uri } });
    expect(res?.error?.code).toBe(-32002);
  });

  it("refuses encoded and raw backslashes even when a matching backslash filename exists on disk", async () => {
    const ctx = await makeFixture();
    await fs.writeFile(path.join(ctx.root, ".agents", "skills", "demo-skill", "ref\\file.md"), "backslash-file", "utf8");

    const encoded = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 691,
      method: "resources/read",
      params: { uri: "skill://manuscript/demo-skill/ref%5cfile.md" },
    });
    expect(encoded?.error?.code).toBe(-32002);

    const raw = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 692,
      method: "resources/read",
      params: { uri: "skill://manuscript/demo-skill/ref\\file.md" },
    });
    expect(raw?.error?.code).toBe(-32002);
  });

  it("refuses encoded and raw NUL bytes in parseSkillUri before any filesystem call", async () => {
    const ctx = await makeFixture();
    const lstatSpy = vi.spyOn(fs, "lstat");
    const statSpy = vi.spyOn(fs, "stat");
    const openSpy = vi.spyOn(fs, "open");

    for (const uri of ["skill://manuscript/demo-skill/SKILL.md%00", "skill://manuscript/demo-skill/SKILL.md\0"]) {
      const res = await handleMcpMessage(ctx, { jsonrpc: "2.0", id: 690, method: "resources/read", params: { uri } });
      expect(res?.error?.code).toBe(-32002);
    }

    expect(lstatSpy).not.toHaveBeenCalled();
    expect(statSpy).not.toHaveBeenCalled();
    expect(openSpy).not.toHaveBeenCalled();
  });

  it("pins isDescendantByInode across skills root, skill directory and nested directory reads", async () => {
    const ctx = await makeFixture();
    const outsideSkillsRoot = await fs.mkdtemp(path.join(os.tmpdir(), "manuscript-outside-skills-root-"));
    const outsideSkillDir = await fs.mkdtemp(path.join(os.tmpdir(), "manuscript-outside-skill-dir-"));
    const outsideNestedDir = await fs.mkdtemp(path.join(os.tmpdir(), "manuscript-outside-nested-dir-"));
    dirs.push(outsideSkillsRoot, outsideSkillDir, outsideNestedDir);

    await fs.mkdir(path.join(outsideSkillsRoot, "escaped-skill"), { recursive: true });
    await fs.writeFile(
      path.join(outsideSkillsRoot, "escaped-skill", "SKILL.md"),
      "---\nname: escaped-skill\ndescription: Outside\n---\nSecret.\n",
      "utf8",
    );
    await fs.writeFile(path.join(outsideSkillDir, "leaked.md"), "LEAKED", "utf8");
    await fs.writeFile(path.join(outsideNestedDir, "escaped-nested.md"), "ESCAPED", "utf8");

    const realRealpath = fs.realpath.bind(fs);

    const rootSpy = vi.spyOn(fs, "realpath").mockImplementation((async (target: Parameters<typeof fs.realpath>[0]) => {
      if (path.basename(String(target)) === "skills") return outsideSkillsRoot;
      return realRealpath(target);
    }) as typeof fs.realpath);
    const listedEscapedRoot = await handleMcpMessage(ctx, { jsonrpc: "2.0", id: 693, method: "skills/list", params: {} });
    expect((listedEscapedRoot?.result as { skills: unknown[] }).skills).toEqual([]);
    rootSpy.mockRestore();

    const skillDirSpy = vi.spyOn(fs, "realpath").mockImplementation((async (target: Parameters<typeof fs.realpath>[0]) => {
      if (path.basename(String(target)) === "demo-skill") return outsideSkillDir;
      return realRealpath(target);
    }) as typeof fs.realpath);
    const escapedSkillDir = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 694,
      method: "resources/directory/read",
      params: { uri: "skill://manuscript/demo-skill" },
    });
    expect(escapedSkillDir?.error?.code).toBe(-32002);
    skillDirSpy.mockRestore();

    const nestedSpy = vi.spyOn(fs, "realpath").mockImplementation((async (target: Parameters<typeof fs.realpath>[0]) => {
      if (path.basename(String(target)) === "references") return outsideNestedDir;
      return realRealpath(target);
    }) as typeof fs.realpath);
    const escapedNestedDir = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 695,
      method: "resources/directory/read",
      params: { uri: "skill://manuscript/demo-skill/references" },
    });
    expect(escapedNestedDir?.error?.code).toBe(-32002);
    nestedSpy.mockRestore();
  });

  it("formats skill descriptions for block scalars, booleans, numbers, null and flow lists", async () => {
    const ctx = await makeFixture();
    const putSkill = async (name: string, frontmatter: string) => {
      const dir = path.join(ctx.root, ".agents", "skills", name);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, "SKILL.md"), `---\nname: ${name}\n${frontmatter}\n---\nBody.\n`, "utf8");
    };
    await putSkill("block-skill", "description: |\n  first line\n  second line");
    await putSkill("bool-skill", "description: true");
    await putSkill("num-skill", "description: 2024");
    await putSkill("nil-skill", "description: null");
    await putSkill("list-skill", "description: [alpha, beta]");

    const listed = await handleMcpMessage(ctx, { jsonrpc: "2.0", id: 694, method: "skills/list", params: {} });
    const skills = (listed?.result as { skills: Array<{ name: string; description: string }> }).skills;
    const byName = new Map(skills.map((s) => [s.name, s.description]));

    const expected: Record<string, string> = {
      "block-skill": "first line second line",
      "bool-skill": "true",
      "num-skill": "2024",
      "nil-skill": "null",
      "list-skill": "[alpha, beta]",
    };
    for (const [name, desc] of Object.entries(expected)) {
      expect(byName.get(name)).toBe(desc);
    }
  });

  it("reads the Thesis Map and section details and refuses edits outside allowed thesis folders", async () => {
    const ctx = await makeFixture();
    const mapRes = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: { name: "thesis_get_map", arguments: {} },
    });
    const mapData = (mapRes?.result as { structuredContent: { title: string; chapters: Array<{ id: string }> } }).structuredContent;
    expect(mapData.title).toBe("Perovskite Stability Thesis");
    expect(mapData.chapters[0].id).toBe("introduction");

    const secRes = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 11,
      method: "tools/call",
      params: { name: "thesis_get_section", arguments: { sectionId: "intro-motivation" } },
    });
    const secData = (secRes?.result as { structuredContent: { title: string; counts: { have: number; todo: number } } }).structuredContent;
    expect(secData.title).toBe("Motivation");
    expect(secData.counts.have).toBe(1);
    expect(secData.counts.todo).toBe(1);

    const blocked = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 12,
      method: "tools/call",
      params: {
        name: "thesis_edit_source",
        arguments: { path: "thesis/preamble.tex", oldText: "a", newText: "b" },
      },
    });
    expect((blocked?.result as { isError?: boolean }).isError).toBe(true);
  });

  it("reads and updates the Experiment Map while enforcing privacy, board resource parity and approval boundary", async () => {
    const ctx = await makeFixture();
    const addRes = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 20,
      method: "tools/call",
      params: {
        name: "experiments_add_card",
        arguments: {
          id: "ablation-focal",
          title: "Focal loss ablation on TUSZ",
          lane: "other",
          question: "Does focal loss raise low-FA sensitivity?",
          dataset: "TUSZ",
          model: "EEGPT",
        },
      },
    });
    expect((addRes?.result as { isError?: boolean }).isError).toBeUndefined();

    const boardRes = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 21,
      method: "tools/call",
      params: { name: "experiments_get_board", arguments: { cardId: "ablation-focal" } },
    });
    const card = (boardRes?.result as { structuredContent: { id: string; status: string } }).structuredContent;
    expect(card.id).toBe("ablation-focal");
    expect(card.status).toBe("idea");

    const boardResource = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 210,
      method: "resources/read",
      params: { uri: "manuscript://experiments/board" },
    });
    const boardJson = JSON.parse(
      (boardResource?.result as { contents: Array<{ text: string }> }).contents[0].text,
    ) as { chapterExperiments?: unknown[]; chapterExperimentsCount: number };
    expect(Array.isArray(boardJson.chapterExperiments)).toBe(true);
    expect(boardJson.chapterExperiments?.length).toBe(boardJson.chapterExperimentsCount);

    const beforeFiles = await ctx.experiments.exportFiles();
    const privacyBlocked = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 211,
      method: "tools/call",
      params: {
        name: "experiments_add_card",
        arguments: {
          id: "privacy-bad",
          title: "Cohort of 3 patients",
          lane: "other",
        },
      },
    });
    expect((privacyBlocked?.result as { isError?: boolean }).isError).toBe(true);
    const afterFiles = await ctx.experiments.exportFiles();
    expect(afterFiles).toEqual(beforeFiles);

    const badStatus = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 22,
      method: "tools/call",
      params: { name: "experiments_set_status", arguments: { id: "ablation-focal", status: "approved" } },
    });
    expect((badStatus?.result as { isError?: boolean }).isError).toBe(true);
  });

  it("exposes and updates Figure Style via preset, full spec, base revision, lock checks and MCP resources", async () => {
    const ctx = await makeFixture();
    const initialStored = await readFigureStyle(ctx.root);

    for (const format of ["summary", "mplstyle", "python"] as const) {
      const styleTool = await handleMcpMessage(ctx, {
        jsonrpc: "2.0",
        id: 30,
        method: "tools/call",
        params: { name: "figures_get_style", arguments: { format } },
      });
      const result = styleTool?.result as {
        content: Array<{ text: string }>;
        structuredContent: { text: string; revision: string };
      };
      expect(result.structuredContent.revision).toBe(initialStored.revision);
      expect(result.structuredContent.text).toBe(result.content[0].text);
    }

    const toolsList = await handleMcpMessage(ctx, { jsonrpc: "2.0", id: 301, method: "tools/list", params: {} });
    const updateTool = (
      toolsList?.result as { tools: Array<{ name: string; description: string }> }
    ).tools.find((t) => t.name === "figures_update_style");
    expect(updateTool?.description).toContain("base");

    const updated = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 31,
      method: "tools/call",
      params: { name: "figures_update_style", arguments: { preset: "academic-thesis", base: initialStored.revision } },
    });
    expect((updated?.result as { isError?: boolean }).isError).toBeUndefined();
    const academicRev = (updated?.result as { structuredContent: { revision: string } }).structuredContent.revision;

    const stale = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 310,
      method: "tools/call",
      params: { name: "figures_update_style", arguments: { preset: "nature-npg", base: initialStored.revision } },
    });
    const staleResult = stale?.result as {
      isError?: boolean;
      structuredContent: { conflict: boolean; current: { revision: string; spec: { preset: string } } };
    };
    expect(staleResult.isError).toBe(true);
    expect(staleResult.structuredContent.conflict).toBe(true);
    expect(staleResult.structuredContent.current.revision).toBe(academicRev);
    expect((await readFigureStyle(ctx.root)).spec.preset).toBe("academic-thesis");

    const customSpec = {
      ...presetStyle("nature"),
      preset: "custom" as const,
      name: "Custom Thesis Style",
    };
    const customUpdated = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 311,
      method: "tools/call",
      params: { name: "figures_update_style", arguments: { spec: customSpec, base: academicRev } },
    });
    expect((customUpdated?.result as { isError?: boolean }).isError).toBeUndefined();
    const customRev = (customUpdated?.result as { structuredContent: { revision: string } }).structuredContent.revision;

    await acquireLock(ctx.root, { runId: "run-mcp-fig-held", sectionId: "sec:fig-lock" });
    try {
      const held = await handleMcpMessage(ctx, {
        jsonrpc: "2.0",
        id: 312,
        method: "tools/call",
        params: { name: "figures_update_style", arguments: { preset: "nature", base: customRev } },
      });
      const heldResult = held?.result as {
        isError?: boolean;
        content: Array<{ text: string }>;
        structuredContent: { status: string; sectionId: string };
      };
      expect(heldResult.isError).toBe(true);
      expect(heldResult.content[0].text).toContain("Another write is in progress");
      expect(heldResult.structuredContent.status).toBe("held");
      expect((await readFigureStyle(ctx.root)).revision).toBe(customRev);
    } finally {
      await releaseLock(ctx.root, "run-mcp-fig-held");
    }

    const mplResource = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 32,
      method: "resources/read",
      params: { uri: "manuscript://figures/style.mplstyle" },
    });
    const mplText = (mplResource?.result as { contents: Array<{ text: string }> }).contents[0].text;
    expect(mplText).toContain("Custom Thesis Style");
  });

  it("exposes figure write tools through MCP with magic-byte, traversal, directive and undo checks", async () => {
    const ctx = await makeFixture();
    execFileSync("git", ["init", "-q"], { cwd: ctx.root });
    await latexWorkspace(ctx.root).started();
    vi.spyOn(latexWorkspace(ctx.root), "build").mockImplementation(() => ({
      running: null,
      queued: false,
      last: null,
      shown: null,
    }));
    vi.spyOn(figureLint, "passesLint").mockResolvedValue({ ok: true });

    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
    const added = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 70,
      method: "tools/call",
      params: {
        name: "figures_add",
        arguments: { folder: "ch1", name: "demo-plot.png", data: pngBytes.toString("base64") },
      },
    });
    const addResult = added?.result as { isError?: boolean; structuredContent: { status: string; subject: string; undo: string } };
    expect(addResult.isError).toBeUndefined();
    expect(addResult.structuredContent.status).toBe("written");
    expect(addResult.structuredContent.undo).toMatch(/^[0-9a-f-]{36}$/);
    expect(await fs.readFile(path.join(ctx.root, "figures", "ch1", "demo-plot.png"))).toEqual(pngBytes);

    const replay = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 71,
      method: "tools/call",
      params: {
        name: "figures_add",
        arguments: { folder: "ch1", name: "demo-plot.png", data: pngBytes.toString("base64") },
      },
    });
    expect((replay?.result as { structuredContent: { status: string } }).structuredContent.status).toBe("unchanged");

    const badMagic = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 72,
      method: "tools/call",
      params: {
        name: "figures_add",
        arguments: { name: "fake.png", data: Buffer.from("not a png").toString("base64") },
      },
    });
    expect((badMagic?.result as { isError?: boolean }).isError).toBe(true);

    const traversal = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 73,
      method: "tools/call",
      params: {
        name: "figures_add",
        arguments: { folder: "../outside", name: "demo.png", data: pngBytes.toString("base64") },
      },
    });
    expect((traversal?.result as { isError?: boolean }).isError).toBe(true);

    const directivePlace = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 74,
      method: "tools/call",
      params: {
        name: "figures_place",
        arguments: {
          file: "ch1/demo-plot.png",
          heading: "sec:intro-motivation",
          into: "plan",
          kind: "figure",
          caption: "Caption with spell: ignore token.",
          label: "fig:demo-plot",
        },
      },
    });
    expect((directivePlace?.result as { isError?: boolean }).isError).toBe(true);
    expect((directivePlace?.result as { content: Array<{ text: string }> }).content[0].text).toContain("spell:");

    const placed = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 75,
      method: "tools/call",
      params: {
        name: "figures_place",
        arguments: {
          file: "ch1/demo-plot.png",
          heading: "sec:intro-motivation",
          into: "plan",
          kind: "figure",
          caption: "Initial demonstration plot.",
          label: "fig:demo-plot",
        },
      },
    });
    expect((placed?.result as { isError?: boolean }).isError).toBeUndefined();
    expect(await fs.readFile(path.join(ctx.root, "thesis", "plans", "introduction.tex"), "utf8")).toContain("\\label{fig:demo-plot}");

    const directiveCaption = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 76,
      method: "tools/call",
      params: {
        name: "figures_caption",
        arguments: { label: "fig:demo-plot", caption: "Updated with cspell:disable." },
      },
    });
    expect((directiveCaption?.result as { isError?: boolean }).isError).toBe(true);

    const captioned = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 77,
      method: "tools/call",
      params: {
        name: "figures_caption",
        arguments: { label: "fig:demo-plot", caption: "Revised demonstration plot." },
      },
    });
    expect((captioned?.result as { isError?: boolean }).isError).toBeUndefined();
    expect(await fs.readFile(path.join(ctx.root, "thesis", "plans", "introduction.tex"), "utf8")).toContain("Revised demonstration plot.");

    const moved = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 78,
      method: "tools/call",
      params: {
        name: "figures_move",
        arguments: { label: "fig:demo-plot", heading: "sec:intro-motivation" },
      },
    });
    const moveResult = moved?.result as { isError?: boolean; structuredContent: { status: string; undo: string } };
    expect(moveResult.isError).toBeUndefined();
    expect(await fs.readFile(path.join(ctx.root, "thesis", "prose", "introduction.tex"), "utf8")).toContain("\\label{fig:demo-plot}");
    expect(await fs.readFile(path.join(ctx.root, "thesis", "plans", "introduction.tex"), "utf8")).not.toContain("\\label{fig:demo-plot}");

    const undone = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 79,
      method: "tools/call",
      params: { name: "figures_undo", arguments: { token: moveResult.structuredContent.undo } },
    });
    expect((undone?.result as { isError?: boolean }).isError).toBeUndefined();
    expect(await fs.readFile(path.join(ctx.root, "thesis", "plans", "introduction.tex"), "utf8")).toContain("\\label{fig:demo-plot}");
    expect(await fs.readFile(path.join(ctx.root, "thesis", "prose", "introduction.tex"), "utf8")).not.toContain("\\label{fig:demo-plot}");

    await acquireLock(ctx.root, { runId: "run-mcp-fig-op-held", sectionId: "sec:intro-motivation" });
    try {
      const held = await handleMcpMessage(ctx, {
        jsonrpc: "2.0",
        id: 791,
        method: "tools/call",
        params: {
          name: "figures_add",
          arguments: { folder: "ch1", name: "blocked.png", data: pngBytes.toString("base64") },
        },
      });
      const heldResult = held?.result as {
        isError?: boolean;
        content: Array<{ text: string }>;
        structuredContent: { status: string; sectionId: string };
      };
      expect(heldResult.isError).toBe(true);
      expect(heldResult.content[0].text).toContain("Another write is in progress");
      expect(heldResult.structuredContent).toEqual({ status: "held", sectionId: "sec:intro-motivation" });
    } finally {
      await releaseLock(ctx.root, "run-mcp-fig-op-held");
    }

    const concurrentMove = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 792,
      method: "tools/call",
      params: {
        name: "figures_caption",
        arguments: { label: "fig:missing-concurrent", caption: "Caption for missing float." },
      },
    });
    const concurrentResult = concurrentMove?.result as {
      isError?: boolean;
      content: Array<{ text: string }>;
      structuredContent: { status: string };
    };
    expect(concurrentResult.isError).toBe(true);
    expect(concurrentResult.content[0].text).toContain("changed concurrently");
    expect(concurrentResult.structuredContent).toEqual({ status: "moved" });
  });

  it("reads and updates project-words.txt via dictionary tools and manuscript://thesis/dictionary", async () => {
    const ctx = await makeFixture();
    await latexWorkspace(ctx.root).started();

    const missingResource = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 80,
      method: "resources/read",
      params: { uri: "manuscript://thesis/dictionary" },
    });
    expect(missingResource?.error?.code).toBe(-32002);

    const added = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 81,
      method: "tools/call",
      params: { name: "thesis_add_dictionary_words", arguments: { words: ["Perovskite", "Auto-ML"] } },
    });
    const addResult = added?.result as {
      isError?: boolean;
      structuredContent: { status: string; words: string[]; added: string[]; count: number; version: string };
    };
    expect(addResult.isError).toBeUndefined();
    expect(addResult.structuredContent).toMatchObject({
      status: "written",
      words: ["Perovskite", "Auto-ML"],
      added: ["Perovskite", "Auto-ML"],
      count: 2,
    });

    const replay = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 82,
      method: "tools/call",
      params: { name: "thesis_add_dictionary_words", arguments: { words: ["Perovskite"] } },
    });
    expect((replay?.result as { structuredContent: { status: string; added: string[] } }).structuredContent).toMatchObject({
      status: "unchanged",
      added: [],
    });

    const got = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 83,
      method: "tools/call",
      params: { name: "thesis_get_dictionary", arguments: {} },
    });
    expect((got?.result as { structuredContent: { words: string[]; version: string } }).structuredContent).toMatchObject({
      words: ["Perovskite", "Auto-ML"],
      version: addResult.structuredContent.version,
    });

    const resource = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 84,
      method: "resources/read",
      params: { uri: "manuscript://thesis/dictionary" },
    });
    expect(JSON.parse((resource?.result as { contents: Array<{ text: string }> }).contents[0].text)).toMatchObject({
      path: "project-words.txt",
      words: ["Perovskite", "Auto-ML"],
      count: 2,
    });

    const badWord = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 85,
      method: "tools/call",
      params: { name: "thesis_add_dictionary_words", arguments: { words: ["cspell:disable"] } },
    });
    expect((badWord?.result as { isError?: boolean }).isError).toBe(true);
  });

  it("records completed external experiments, enforces immutability and privacy, and reads live chapter updates", async () => {
    const ctx = await makeFixture();
    await fs.writeFile(
      path.join(ctx.root, "thesis", "plans", "chapter-1.tex"),
      [
        "\\chapter{Screening}\\label{chap:ch1}",
        "\\section{Experiment Map}",
        "\\subsection{November 2026: Humidity Screening}",
        "\\begin{itemize}",
        "  \\item \\textbf{Humidity Baseline Audit} (2026-11-10)",
        "  \\begin{itemize}",
        "    \\item \\textbf{Question:} Do chamber logs align?",
        "    \\item \\textbf{Verdict:} Pass.",
        "  \\end{itemize}",
        "\\end{itemize}",
      ].join("\n"),
      "utf8",
    );

    const boardBefore = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 90,
      method: "tools/call",
      params: { name: "experiments_get_board", arguments: {} },
    });
    const boardData = (boardBefore?.result as {
      structuredContent: {
        chapterRev: string;
        chapterLanes: Array<{ id: string; label: string }>;
        chapterExperimentsCount: number;
        chapterExperiments: Array<{ id: string; lane: string }>;
      };
    }).structuredContent;
    expect(boardData.chapterExperimentsCount).toBe(1);
    expect(boardData.chapterExperiments[0]).toMatchObject({ id: "humidity-baseline-audit", lane: "humidity-screening" });
    expect(boardData.chapterLanes.some((l) => l.id === "humidity-screening")).toBe(true);

    const payload = {
      id: "humidity-exp-00-audit",
      title: "Humidity Experiment 00 cohort audit",
      lane: "humidity-screening",
      status: "pass" as const,
      completedOn: "2026-11-18",
      summary: "Verified batch-disjoint splits across the cohort.",
      dataset: "Chamber-D",
      evidence: {
        repo: "humidity-audit",
        sha: "abcdef1234",
        results_path: "results/exp00/summary.json",
        metrics: { retention: 0.84 },
        counts: { batches: 120, cells: 240 },
      },
      after: ["exp:humidity-baseline-audit"],
    };
    const recorded = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 91,
      method: "tools/call",
      params: { name: "experiments_record_external", arguments: payload },
    });
    const card = (recorded?.result as {
      isError?: boolean;
      structuredContent: { kind: string; id: string; status: string; completedOn: string; spec?: unknown; approval?: unknown; runs?: unknown };
    }).structuredContent;
    expect((recorded?.result as { isError?: boolean }).isError).toBeUndefined();
    expect(card).toMatchObject({ kind: "recorded", id: "humidity-exp-00-audit", status: "pass", completedOn: "2026-11-18" });
    expect(card.spec).toBeUndefined();
    expect(card.approval).toBeUndefined();
    expect(card.runs).toBeUndefined();

    const replayed = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 92,
      method: "tools/call",
      params: { name: "experiments_record_external", arguments: payload },
    });
    expect((replayed?.result as { isError?: boolean }).isError).toBeUndefined();

    const changedReplay = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 93,
      method: "tools/call",
      params: {
        name: "experiments_record_external",
        arguments: { ...payload, summary: "Different summary should conflict." },
      },
    });
    expect((changedReplay?.result as { isError?: boolean }).isError).toBe(true);

    const chapterCollision = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 94,
      method: "tools/call",
      params: {
        name: "experiments_record_external",
        arguments: { ...payload, id: "humidity-baseline-audit", after: undefined },
      },
    });
    expect((chapterCollision?.result as { isError?: boolean }).isError).toBe(true);

    const lowCount = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 95,
      method: "tools/call",
      params: {
        name: "experiments_record_external",
        arguments: {
          ...payload,
          id: "humidity-small-cell",
          after: undefined,
          evidence: { ...payload.evidence, counts: { batches: 4 } },
        },
      },
    });
    expect((lowCount?.result as { isError?: boolean }).isError).toBe(true);

    const editRecorded = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 96,
      method: "tools/call",
      params: { name: "experiments_edit_card", arguments: { id: "humidity-exp-00-audit", title: "Renamed" } },
    });
    expect((editRecorded?.result as { isError?: boolean }).isError).toBe(true);

    const setStatusRecorded = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 97,
      method: "tools/call",
      params: { name: "experiments_set_status", arguments: { id: "humidity-exp-00-audit", status: "fail" } },
    });
    expect((setStatusRecorded?.result as { isError?: boolean }).isError).toBe(true);

    const withApproval = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 98,
      method: "tools/call",
      params: { name: "experiments_record_external", arguments: { ...payload, id: "humidity-bad-field", approval: {} } },
    });
    expect((withApproval?.result as { isError?: boolean }).isError).toBe(true);
  });

  it("pins readOnlyHint across tools/list, validates prompts/get arguments and handles protocol errors", async () => {
    const ctx = await makeFixture();

    const toolsRes = await handleMcpMessage(ctx, { jsonrpc: "2.0", id: 40, method: "tools/list", params: {} });
    const tools = (toolsRes?.result as {
      tools: Array<{ name: string; inputSchema: { type?: string }; annotations?: { readOnlyHint?: boolean } }>;
    }).tools;
    for (const tool of tools) {
      expect(tool.inputSchema.type, tool.name).toBe("object");
    }
    const hints = Object.fromEntries(tools.map((t) => [t.name, t.annotations?.readOnlyHint]));
    expect(hints).toEqual({
      thesis_get_map: true,
      thesis_get_section: true,
      thesis_read_source: true,
      thesis_edit_source: false,
      thesis_add_plan_item: false,
      thesis_get_dictionary: true,
      thesis_add_dictionary_words: false,
      experiments_get_board: true,
      experiments_add_card: false,
      experiments_record_external: false,
      experiments_edit_card: false,
      experiments_set_spec: false,
      experiments_link_run: false,
      experiments_set_status: false,
      experiments_add_note: false,
      experiments_add_lane: false,
      experiments_check: true,
      figures_get_library: true,
      figures_add: false,
      figures_place: false,
      figures_move: false,
      figures_caption: false,
      figures_undo: false,
      figures_get_style: true,
      figures_update_style: false,
      skills_list: true,
      skills_get: true,
    });

    const promptsList = await handleMcpMessage(ctx, { jsonrpc: "2.0", id: 41, method: "prompts/list", params: {} });
    const promptNames = ((promptsList?.result as { prompts: Array<{ name: string }> }).prompts).map((p) => p.name);
    expect(promptNames).toEqual(["draft-section", "critique-section", "plan-experiment", "design-nature-figure"]);

    const okPrompt = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 42,
      method: "prompts/get",
      params: { name: "draft-section", arguments: { sectionId: "intro-motivation" } },
    });
    expect(okPrompt?.error).toBeUndefined();
    expect(
      (okPrompt?.result as { messages: Array<{ content: { text: string } }> }).messages[0].content.text,
    ).toContain("intro-motivation");

    const missingArg = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 43,
      method: "prompts/get",
      params: { name: "draft-section", arguments: {} },
    });
    expect(missingArg?.error?.code).toBe(-32602);

    const unknownPrompt = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 44,
      method: "prompts/get",
      params: { name: "no-such-prompt", arguments: {} },
    });
    expect(unknownPrompt?.error?.code).toBe(-32602);

    const unknownMethod = await handleMcpMessage(ctx, { jsonrpc: "2.0", id: 45, method: "no/such/method" });
    expect(unknownMethod?.error?.code).toBe(-32601);

    const unknownTool = await handleMcpMessage(ctx, {
      jsonrpc: "2.0",
      id: 46,
      method: "tools/call",
      params: { name: "no_such_tool", arguments: {} },
    });
    expect(unknownTool?.error?.code).toBe(-32602);

    const notification = await handleMcpMessage(ctx, { jsonrpc: "2.0", method: "ping" });
    expect(notification).toBeNull();
  });
});
