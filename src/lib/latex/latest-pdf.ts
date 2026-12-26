import { asStorage, type StorageInput } from "../workspace/index.ts";
import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import type { BuildOutcome, BuildRecord } from "./types";

export const BUILD_ID = /^\d{13}-\d{1,9}$/;

type BuiltRecord = BuildRecord & { outcome: Extract<BuildOutcome, { kind: "built" }> };

export function isBuildTime(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}(?:$|T)/.test(value) && Number.isFinite(Date.parse(value));
}

export function parseBuiltRecord(text: string, id: string): BuiltRecord | null {
  try {
    const record = JSON.parse(text);
    if (record?.id === id && record.outcome?.kind === "built" && isBuildTime(record.startedAt)) {
      return record;
    }
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  return null;
}

function disappeared(error: unknown): boolean {
  return ["ENOENT", "ENOTDIR", "ELOOP"].includes((error as NodeJS.ErrnoException).code ?? "");
}

async function builtPdfRecords(input: StorageInput) {
  const { cache } = asStorage(input);
  const builds = cache.dir("latex/builds");
  for (const directory of [cache.base, path.dirname(builds), builds]) {
    const stat = await fs.lstat(/* turbopackIgnore: true */ directory).catch((error) => {
      if (disappeared(error)) return null;
      throw error;
    });
    if (!stat?.isDirectory()) return [];
  }
  const names = await fs.readdir(/* turbopackIgnore: true */ builds, { withFileTypes: true }).catch((error) => {
    if (disappeared(error)) return [];
    throw error;
  });
  const records: { record: BuiltRecord; file: string; bytes: number; source: { root: string; relative: string } }[] = [];
  for (const dir of names) {
    if (!dir.isDirectory() || !BUILD_ID.test(dir.name)) continue;
    const folder = path.join(builds, dir.name);
    const file = path.join(folder, "main.pdf");
    try {
      if (!(await fs.lstat(folder)).isDirectory()) continue;
      const recordPath = path.join(folder, "record.json");
      if (!(await fs.lstat(recordPath)).isFile()) continue;
      const handle = await fs.open(recordPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      let record;
      try {
        if (!(await handle.stat()).isFile()) continue;
        record = parseBuiltRecord(await handle.readFile("utf8"), dir.name);
      } finally { await handle.close(); }
      if (!record) continue;
      const pdf = await fs.lstat(file);
      if (pdf.isFile() && pdf.nlink === 1) records.push({ record, file, bytes: pdf.size,
        source: { root: builds, relative: `${dir.name}/main.pdf` } });
    } catch (error) {
      if (!disappeared(error)) throw error;
    }
  }
  return records.sort((a, b) => Date.parse(b.record.startedAt) - Date.parse(a.record.startedAt) ||
    b.record.id.localeCompare(a.record.id));
}

export async function latestBuiltPdf(input: StorageInput): Promise<{ build: string; builtAt: string; file: string; bytes: number; source: { root: string; relative: string } } | null> {
  const [latest] = await builtPdfRecords(input);
  return latest ? { build: latest.record.id, builtAt: latest.record.startedAt, file: latest.file, bytes: latest.bytes, source: latest.source } : null;
}
