import { z } from "zod";
import { getSkill, listSkills, readSkillResource } from "../skills";
import { defineTool, fail, ok, type AnyToolDef } from "../tool";

export function skillTools(): AnyToolDef[] {
  return [
    defineTool({
      name: "skills_list",
      description:
        "List every Agent Skill exposed by Manuscript under SEP-2640 (io.modelcontextprotocol/skills), including frontmatter and SHA-256 file manifests.",
      inputSchema: z.strictObject({}),
      annotations: { readOnlyHint: true },
      async run(_args, ctx) {
        return ok({ skills: await listSkills(ctx.root) });
      },
    }),
    defineTool({
      name: "skills_get",
      description:
        "Read one Agent Skill manifest and its SKILL.md body by skill name (for example 'academic-prose', 'nature-figures', 'phd-researcher') or skill:// URI.",
      inputSchema: z.strictObject({
        skill: z.string().min(1),
      }),
      annotations: { readOnlyHint: true },
      async run(args, ctx) {
        const manifest = await getSkill(ctx.root, args.skill);
        if (!manifest) return fail(`Skill '${args.skill}' was not found.`);
        const body = await readSkillResource(ctx.root, manifest.uri);
        return ok({ skill: manifest, content: body?.text ?? "" });
      },
    }),
  ];
}
