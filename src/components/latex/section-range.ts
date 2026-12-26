import { Text } from "@codemirror/state";

export interface SectionRange {
  from: number;
  to: number;
  firstLine: number;
  lastLine: number;
}

const levels = { chapter: 0, section: 1, subsection: 2, subsubsection: 3 };

export function uncomment(line: string): string {
  for (let i = 0; i < line.length; i++) {
    if (line[i] !== "%") continue;
    let escapes = 0;
    for (let j = i - 1; j >= 0 && line[j] === "\\"; j--) escapes++;
    if (escapes % 2 === 0) return line.slice(0, i);
  }
  return line;
}

export function headingLevel(line: string): number | null {
  const match = uncomment(line).match(/^\s*\\(chapter|section|subsection|subsubsection)\*?\s*(?:\[|\{)/);
  return match ? levels[match[1] as keyof typeof levels] : null;
}

export function sectionRange(source: string | Text, label: string | null): SectionRange | null {
  if (label === null) return null;
  const doc = typeof source === "string" ? Text.of(source.split("\n")) : source;
  let heading: { line: number; level: number } | null = null;
  let selected: { line: number; level: number } | null = null;
  let lastLine = doc.lines;
  for (let number = 1; number <= doc.lines; number++) {
    const line = uncomment(doc.line(number).text);
    const level = headingLevel(line);
    if (selected && level !== null && level <= selected.level) {
      lastLine = number - 1;
      break;
    }
    if (level !== null) heading = { line: number, level };
    if (!selected && heading && [...line.matchAll(/\\label\s*\{([^}]+)\}/g)].some((match) => match[1] === label)) selected = heading;
  }
  if (!selected) return null;
  return { from: doc.line(selected.line).from, to: doc.line(lastLine).to, firstLine: selected.line, lastLine };
}

export function sectionEndLine(source: string, range: SectionRange): number {
  const doc = Text.of(source.split("\n"));
  for (let number = range.lastLine; number > range.firstLine; number--) {
    const text = uncomment(doc.line(number).text).trim();
    if (text && !/^\\(?:clearpage|cleardoublepage|newpage|pagebreak|nopagebreak)\s*(?:\[\d\])?\s*$/.test(text)) return number;
  }
  return range.firstLine;
}
