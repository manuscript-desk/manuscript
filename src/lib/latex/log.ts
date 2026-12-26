import type { Diagnostic, SourcePath } from "./types";

type Resolve = (file: string) => SourcePath | null;

function unwrapped(log: string): string[] {
  const lines = log.replace(/\r\n/g, "\n").split("\n");
  const result: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    let line = lines[i];
    while (lines[i].length === 79 && i + 1 < lines.length) line += lines[++i];
    result.push(line);
  }
  return result;
}

export function parseLatexLog(log: string, resolve: Resolve): Diagnostic[] {
  const lines = unwrapped(log);
  const stack: ({ file: SourcePath | null; source: boolean } | null)[] = [];
  const diagnostics: Diagnostic[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const error = line.match(/^(.+?):(\d+):\s*(.+)$/);
    const warning = line.match(/^(?:LaTeX|Package\s+\S+|Class\s+\S+) Warning:\s*(.*)$/);
    const box = line.match(/^(?:Overfull|Underfull) \\[hv]box\b/);
    const bang = line.match(/^!\s+(.+)$/);
    const missing = /^(?:Citation|Reference)\s+['`].+['`] on page \d+ undefined/.test(line);
    const file = [...stack].reverse().find((entry) => entry?.source)?.file ?? null;
    if (error || warning || box || bang || missing) {
      let message = error?.[3] ?? warning?.[1] ?? bang?.[1] ?? line;
      if (warning && !/on input line \d+\./.test(message)) {
        for (let j = i + 1; j < Math.min(lines.length, i + 8); j += 1) {
          if (!lines[j].trim() || /^(?:!|LaTeX|Package\s+\S+|Class\s+\S+|Overfull|Underfull)/.test(lines[j])) break;
          message += ` ${lines[j].replace(/^\([^)]*\)\s*/, "").trim()}`;
          if (/on input line \d+\./.test(message)) break;
        }
      }
      const at = message.match(/(?:on input line|at lines?)\s+(\d+)/);
      const diagnostic: Diagnostic = {
        severity: error || bang ? "error" : "warning", origin: "latex",
        file: error ? resolve(error[1]) : file,
        line: error ? Number(error[2]) : at ? Number(at[1]) : null,
        message, context: null,
      };
      if (error || bang) {
        for (let j = i + 1; j < Math.min(lines.length, i + 7); j += 1) {
          const context = lines[j].match(/^l\.(\d+)\s*(.*)$/);
          if (context) {
            diagnostic.context = context[2];
            diagnostic.line ??= Number(context[1]);
            break;
          }
        }
      }
      diagnostics.push(diagnostic);
    }
    for (const token of line.matchAll(/\(([^\s()]*)|\)/g)) {
      if (token[0] === ")") stack.pop();
      else stack.push(/\.(?:tex|sty|cls|bib|aux|bbl|def|cfg|fd)$/.test(token[1])
        ? { file: resolve(token[1]), source: token[1].endsWith(".tex") } : null);
    }
  }
  return diagnostics;
}

export function parseBiberLog(log: string, resolve: Resolve): Diagnostic[] {
  return unwrapped(log).flatMap((line) => {
    const match = line.match(/\b(ERROR|WARN)\s+-\s+(.*)$/);
    if (!match) return [];
    return [{ severity: match[1] === "ERROR" ? "error" : "warning", origin: "biber",
      file: match[2].includes("library.bib") ? resolve("references/library.bib") : null,
      line: null, message: match[2], context: null } satisfies Diagnostic];
  });
}
