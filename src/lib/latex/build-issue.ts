import type { BuildOutcome } from "./types";

export interface BuildIssue {
  kind: "blocked" | "crashed" | "failed";
  buttonLabel: string;
  summary: string;
  action: string;
  pdfNotice: string | null;
  missingTool: string | null;
  detail: string | null;
}

export type ConflictLine =
  | { kind: "same" | "disk" | "mine"; text: string }
  | { kind: "gap"; count: number };

const TEX_TOOLS = new Set(["latexmk", "pdflatex", "xelatex", "lualatex", "biber", "synctex", "tex", "bibtex"]);

const KNOWN_MISSING_TOOLS = [
  "chktex",
  "latexmk",
  "biber",
  "latexindent",
  "cspell",
  "markdownlint-cli2",
  "pdflatex",
  "python3",
] as const;

function basename(command: string): string {
  const clean = command.replace(/^['"`]|['"`]$/g, "");
  const parts = clean.split("/");
  return parts[parts.length - 1] || clean;
}

export function extractMissingTool(text: string): string | null {
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!/(?:No such file or directory|command not found|\bnot found)\b/i.test(line)) continue;
    for (const tool of KNOWN_MISSING_TOOLS) {
      const escaped = tool.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (
        new RegExp(`(?:^|[\\s:/'"])${escaped}['"]?:\\s*(?:No such file or directory|command not found|not found)\\b`).test(line)
        || new RegExp(`(?:^|[\\s:/'"])${escaped}['"]?\\s+(?:No such file or directory|command not found|not found)\\b`).test(line)
        || new RegExp(`command not found:\\s*['"]?(?:\\S+/)?${escaped}['"]?(?:\\s|$)`).test(line)
      ) {
        return tool;
      }
    }
  }
  const patterns = [
    /\bspawn\s+([^\s]+)\s+ENOENT\b/i,
    /(?:^|\n)(?:\/bin\/(?:ba|z)?sh:\s*(?:line \d+:\s*)?|make(?:\[\d+\])?:\s*|env:\s*)?([^\s:]+):\s*(?:command )?not found\b/im,
    /(?:^|\n)(?:make(?:\[\d+\])?|env):\s*([^\s:]+):\s*No such file or directory\b/im,
    /(?:^|\n)([^\s:]+)\s+is not installed\b/im,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match?.[1]) return basename(match[1]);
  }
  return null;
}

export function describeBuildIssue(outcome: BuildOutcome | null | undefined): BuildIssue | null {
  if (!outcome || outcome.kind === "built") return null;

  if (outcome.kind === "crashed") {
    const tool = extractMissingTool(outcome.message);
    if (tool || /\bENOENT\b/i.test(outcome.message)) {
      const target = tool ?? "the TeX toolchain";
      const setup = tool && TEX_TOOLS.has(tool.toLowerCase())
        ? "Install MacTeX or TeX Live and ensure it is on PATH, then recompile."
        : `Install ${target} and ensure it is on PATH, then recompile.`;
      return {
        kind: "blocked",
        buttonLabel: "Build blocked",
        summary: `Build blocked: ${target} is not installed`,
        action: `${setup} Source edits still autosave, but the PDF is unverified.`,
        pdfNotice: `Preview unavailable until ${target} is installed. Your LaTeX edits are still saved on disk.`,
        missingTool: tool,
        detail: outcome.message,
      };
    }
    if (/sandbox-exec|does not have/i.test(outcome.message)) {
      return {
        kind: "blocked",
        buttonLabel: "Build blocked",
        summary: `Build blocked: ${outcome.message}`,
        action: "Source edits still autosave, but the PDF is unverified.",
        pdfNotice: "Preview unavailable because the TeX build is blocked. Your LaTeX edits are still saved on disk.",
        missingTool: null,
        detail: null,
      };
    }
    return {
      kind: "crashed",
      buttonLabel: "Build error",
      summary: outcome.message,
      action: "Source edits still autosave, but the PDF could not be built.",
      pdfNotice: null,
      missingTool: null,
      detail: null,
    };
  }

  if (outcome.diagnostics.length > 0) return null;

  const tail = outcome.logTail.trim();
  const missingTool = tail ? extractMissingTool(tail) : null;
  if (missingTool) {
    const setup = TEX_TOOLS.has(missingTool.toLowerCase())
      ? "Install MacTeX or TeX Live and ensure it is on PATH, then recompile."
      : `Install ${missingTool} and ensure it is on PATH, then recompile.`;
    return {
      kind: "blocked",
      buttonLabel: "Build blocked",
      summary: `Build blocked: ${missingTool} is not installed`,
      action: `${setup} Source edits still autosave, but the PDF is unverified.`,
      pdfNotice: `Preview unavailable until ${missingTool} is installed. Your LaTeX edits are still saved on disk.`,
      missingTool,
      detail: tail,
    };
  }

  return {
    kind: "failed",
    buttonLabel: "Build failed",
    summary: "The last build failed without a specific TeX diagnostic.",
    action: "Review the build output below, then recompile.",
    pdfNotice: null,
    missingTool: null,
    detail: tail || null,
  };
}

export function diffConflictLines(diskText: string, mineText: string): ConflictLine[] {
  const a = diskText.split("\n");
  const b = mineText.split("\n");
  // Bound dynamic programming on large files by focusing on the changed slice.
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < a.length - prefix && suffix < b.length - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix++;

  const midA = a.slice(prefix, a.length - suffix);
  const midB = b.slice(prefix, b.length - suffix);
  const raw: { kind: "same" | "disk" | "mine"; text: string }[] = [];

  for (let i = 0; i < prefix; i++) raw.push({ kind: "same", text: a[i] });

  if (midA.length * midB.length <= 160_000) {
    const rows = midA.length + 1;
    const cols = midB.length + 1;
    const dp = new Int32Array(rows * cols);
    for (let i = midA.length - 1; i >= 0; i--) {
      for (let j = midB.length - 1; j >= 0; j--) {
        dp[i * cols + j] = midA[i] === midB[j]
          ? dp[(i + 1) * cols + (j + 1)] + 1
          : Math.max(dp[(i + 1) * cols + j], dp[i * cols + (j + 1)]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < midA.length && j < midB.length) {
      if (midA[i] === midB[j]) { raw.push({ kind: "same", text: midA[i] }); i++; j++; }
      else if (dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)]) { raw.push({ kind: "disk", text: midA[i] }); i++; }
      else { raw.push({ kind: "mine", text: midB[j] }); j++; }
    }
    while (i < midA.length) { raw.push({ kind: "disk", text: midA[i++] }); }
    while (j < midB.length) { raw.push({ kind: "mine", text: midB[j++] }); }
  } else {
    for (const text of midA) raw.push({ kind: "disk", text });
    for (const text of midB) raw.push({ kind: "mine", text });
  }

  for (let i = a.length - suffix; i < a.length; i++) raw.push({ kind: "same", text: a[i] });

  const context = 2;
  const keep = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    if (raw[i].kind === "same") continue;
    const from = Math.max(0, i - context);
    const to = Math.min(raw.length - 1, i + context);
    for (let k = from; k <= to; k++) keep[k] = 1;
  }

  const result: ConflictLine[] = [];
  let hidden = 0;
  for (let i = 0; i < raw.length; i++) {
    if (keep[i]) {
      if (hidden > 0) { result.push({ kind: "gap", count: hidden }); hidden = 0; }
      result.push(raw[i]);
    } else {
      hidden++;
    }
  }
  if (hidden > 0 && result.length > 0) result.push({ kind: "gap", count: hidden });
  return result;
}
