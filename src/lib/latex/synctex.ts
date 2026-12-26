import type { PdfBox } from "./types";

export function viewArgs(source: string, pdf: string, line: number, column: number): string[] {
  return ["view", "-i", `${line}:${column}:${source}`, "-o", pdf];
}

export function editArgs(pdf: string, page: number, x: number, y: number): string[] {
  return ["edit", "-o", `${page}:${x}:${y}:${pdf}`];
}

function records(output: string): Record<string, string>[] {
  const result: Record<string, string>[] = [];
  let record: Record<string, string> | null = null;
  for (const line of output.split(/\r?\n/)) {
    if (line === "SyncTeX result begin") record = {};
    else if (line === "SyncTeX result end") {
      if (record) result.push(record);
      record = null;
    } else if (record) {
      const match = line.match(/^([^:]+):(.*)$/);
      if (!match) continue;
      if (match[1] === "Output" && record.Output) {
        result.push(record);
        record = {};
      }
      record[match[1]] = match[2];
    }
  }
  return result;
}

export function parseView(output: string): PdfBox[] {
  return records(output).flatMap((record) => {
    const [page, h, v, width, height] = ["Page", "h", "v", "W", "H"].map((key) => Number(record[key] ?? NaN));
    if (![page, h, v, width, height].every(Number.isFinite) || !Number.isInteger(page) || page < 1 || width < 0 || height < 0) return [];
    return [{ page, left: h, top: v - height, width, height }];
  });
}

export function parseEdit(output: string): { input: string; line: number } | null {
  for (const record of records(output)) {
    const line = Number(record.Line);
    if (record.Input && Number.isInteger(line) && line >= 1) return { input: record.Input, line };
  }
  return null;
}
