import { asStorage, type StorageInput } from "@/lib/workspace";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { latexWorkspace } from "@/lib/latex/workspace";
import { FigureStyleSchema, NATURE_STYLE, presetStyle, renderMplStyle, type FigureStyleSpec, type PresetId } from "./schema";

export const STYLE_JSON_REL = "figures/style.json";
export const STYLE_MPL_REL = "figures/style.mplstyle";

export interface StoredFigureStyle {
  spec: FigureStyleSpec;
  revision: string;
  seeded: boolean;
  paths: { json: string; mplstyle: string };
}

export type SaveFigureStyleResult =
  | ({ status: "saved" } & StoredFigureStyle)
  | { status: "conflict"; current: StoredFigureStyle }
  | { status: "held"; sectionId: string };

function digest(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function serializeStyle(spec: FigureStyleSpec): string {
  return `${JSON.stringify(spec, null, 2)}\n`;
}

async function assertSafePath(root: string, rel: string): Promise<string> {
  const realRoot = await fs.realpath(root);
  const parts = rel.split("/");
  let current = realRoot;
  for (let i = 0; i < parts.length; i += 1) {
    current = path.join(current, parts[i]);
    try {
      const stat = await fs.lstat(current);
      if (stat.isSymbolicLink()) throw new Error(`${rel} cannot traverse or point to a symbolic link.`);
      if (i < parts.length - 1 ? !stat.isDirectory() : !stat.isFile()) {
        throw new Error(`${rel} has an unexpected file type.`);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") break;
      throw error;
    }
  }
  return path.join(realRoot, rel);
}

async function writeStagedFiles(
  entries: ReadonlyArray<{ file: string; content: string }>,
  rollbackAfterFirst?: () => Promise<void>,
): Promise<void> {
  const staged: Array<{ file: string; tmp: string; content: string }> = [];
  for (const entry of entries) {
    await fs.mkdir(path.dirname(entry.file), { recursive: true });
    staged.push({ ...entry, tmp: `${entry.file}.${randomUUID()}.tmp` });
  }
  let renamedCount = 0;
  try {
    for (const item of staged) {
      await fs.writeFile(item.tmp, item.content, { encoding: "utf8", flag: "wx" });
    }
    for (const item of staged) {
      await fs.rename(item.tmp, item.file);
      renamedCount += 1;
    }
  } catch (error) {
    if (renamedCount > 0 && rollbackAfterFirst) {
      try {
        await rollbackAfterFirst();
      } catch (rollbackError) {
        const saveMsg = error instanceof Error ? error.message : String(error);
        const rollbackMsg = rollbackError instanceof Error ? rollbackError.message : String(rollbackError);
        throw new Error(
          `Failed to save figure style (${saveMsg}) and rollback of ${STYLE_JSON_REL} also failed (${rollbackMsg}); ${STYLE_JSON_REL} and ${STYLE_MPL_REL} are now out of step.`,
        );
      }
    }
    throw error;
  } finally {
    await Promise.all(staged.map((item) => fs.rm(item.tmp, { force: true })));
  }
}

async function writeStylePair(
  jsonFile: string,
  jsonContent: string,
  mplFile: string,
  mplContent: string,
): Promise<void> {
  let previousJson: string | null = null;
  try {
    previousJson = await fs.readFile(jsonFile, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  await writeStagedFiles(
    [
      { file: jsonFile, content: jsonContent },
      { file: mplFile, content: mplContent },
    ],
    async () => {
      if (previousJson !== null) {
        await writeStagedFiles([{ file: jsonFile, content: previousJson }]);
      } else {
        await fs.rm(jsonFile, { force: true });
      }
    },
  );
}

export async function readFigureStyle(root: string): Promise<StoredFigureStyle> {
  const jsonFile = await assertSafePath(root, STYLE_JSON_REL);
  let text: string | null = null;
  try {
    text = await fs.readFile(jsonFile, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  if (text === null) {
    const spec = structuredClone(NATURE_STYLE);
    return {
      spec,
      revision: digest(serializeStyle(spec)),
      seeded: true,
      paths: { json: STYLE_JSON_REL, mplstyle: STYLE_MPL_REL },
    };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(text);
  } catch {
    throw new Error(`${STYLE_JSON_REL} is not valid JSON.`);
  }
  const parsed = FigureStyleSchema.safeParse(parsedJson);
  if (!parsed.success) {
    const detail = parsed.error.issues.map((i) => `${i.path.join(".") || "style"}: ${i.message}`).join("; ");
    throw new Error(`${STYLE_JSON_REL} is invalid: ${detail}`);
  }
  return {
    spec: parsed.data,
    revision: digest(text),
    seeded: false,
    paths: { json: STYLE_JSON_REL, mplstyle: STYLE_MPL_REL },
  };
}

export async function saveFigureStyle(
  storage: StorageInput,
  input: FigureStyleSpec,
  options?: { base?: string },
): Promise<SaveFigureStyleResult> {
  const { root } = asStorage(storage);
  const parsed = FigureStyleSchema.parse(input);
  const outcome = await latexWorkspace(storage).authorWrite("a figure style edit", async () => {
    const jsonFile = await assertSafePath(root, STYLE_JSON_REL);
    const mplFile = await assertSafePath(root, STYLE_MPL_REL);
    if (options?.base !== undefined) {
      const current = await readFigureStyle(root);
      if (current.revision !== options.base) {
        return { status: "conflict" as const, current };
      }
    }
    const serialized = serializeStyle(parsed);
    const mpl = renderMplStyle(parsed);
    await writeStylePair(jsonFile, serialized, mplFile, mpl);
    return {
      status: "saved" as const,
      spec: parsed,
      revision: digest(serialized),
      seeded: false,
      paths: { json: STYLE_JSON_REL, mplstyle: STYLE_MPL_REL },
    };
  });
  return outcome;
}

export async function applyFigurePreset(
  storage: StorageInput,
  preset: PresetId,
  options?: { base?: string },
): Promise<SaveFigureStyleResult> {
  return saveFigureStyle(storage, presetStyle(preset), options);
}
