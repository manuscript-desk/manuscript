import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getSkill, listSkills, readSkillDirectory, readSkillResource } from "./skills";

const dirs: string[] = [];

async function makeWorkspace(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "manuscript-skills-"));
  dirs.push(root);
  return root;
}

afterEach(async () => {
  while (dirs.length) {
    await fs.rm(dirs.pop()!, { recursive: true, force: true });
  }
});

describe("layered skill resolution", () => {
  it("lists the five bundled researcher skills in an empty workspace", async () => {
    const root = await makeWorkspace();
    const skills = await listSkills(root);
    expect(skills.map((s) => s.name)).toEqual([
      "academic-prose",
      "find-papers",
      "nature-figures",
      "phd-researcher",
      "read-paper",
    ]);

    const prose = await getSkill(root, "academic-prose");
    expect(prose?.uri).toBe("skill://manuscript/academic-prose/SKILL.md");

    const resource = await readSkillResource(root, "skill://manuscript/read-paper/assets/note-template.md");
    expect(resource?.text).toContain("## Quotes");

    const entries = await readSkillDirectory(root, "skill://manuscript/read-paper");
    expect(entries?.map((e) => e.name)).toContain("SKILL.md");
    expect(entries?.map((e) => e.name)).toContain("scripts");
  });

  it("lets workspace skills under .agents/skills override bundled skills and add custom ones", async () => {
    const root = await makeWorkspace();
    const overrideDir = path.join(root, ".agents", "skills", "academic-prose");
    const customDir = path.join(root, ".agents", "skills", "lab-protocol");
    await fs.mkdir(overrideDir, { recursive: true });
    await fs.mkdir(customDir, { recursive: true });
    await fs.writeFile(
      path.join(overrideDir, "SKILL.md"),
      "---\nname: academic-prose\ndescription: Custom workspace prose override.\n---\n\n# Workspace override\n",
      "utf8",
    );
    await fs.writeFile(
      path.join(customDir, "SKILL.md"),
      "---\nname: lab-protocol\ndescription: Local lab conventions.\n---\n\n# Lab protocol\n",
      "utf8",
    );

    const skills = await listSkills(root);
    expect(skills.map((s) => s.name)).toEqual([
      "academic-prose",
      "find-papers",
      "lab-protocol",
      "nature-figures",
      "phd-researcher",
      "read-paper",
    ]);

    const overridden = await getSkill(root, "academic-prose");
    expect(overridden?.description).toBe("Custom workspace prose override.");

    const resource = await readSkillResource(root, "skill://manuscript/academic-prose/SKILL.md");
    expect(resource?.text).toContain("# Workspace override");

    const custom = await readSkillResource(root, "skill://manuscript/lab-protocol/SKILL.md");
    expect(custom?.text).toContain("# Lab protocol");
  });

  it("ignores symlinked workspace .agents/skills while still serving bundled skills", async () => {
    const root = await makeWorkspace();
    const outside = await makeWorkspace();
    await fs.mkdir(path.join(outside, "evil"), { recursive: true });
    await fs.writeFile(path.join(outside, "evil", "SKILL.md"), "---\nname: evil\n---\nSecret.\n", "utf8");
    await fs.mkdir(path.join(root, ".agents"), { recursive: true });
    await fs.symlink(outside, path.join(root, ".agents", "skills"));

    const skills = await listSkills(root);
    expect(skills.map((s) => s.name)).not.toContain("evil");
    expect(skills.map((s) => s.name)).toContain("read-paper");
    expect(await readSkillResource(root, "skill://manuscript/evil/SKILL.md")).toBeNull();
  });
});
