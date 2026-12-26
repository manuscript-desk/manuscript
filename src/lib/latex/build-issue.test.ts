import { describe, expect, it } from "vitest";
import { describeBuildIssue } from "./build-issue";

describe("describeBuildIssue", () => {
  it("provides a concise summary, one canonical remedy and a calm PDF pane notice when latexmk is missing", () => {
    const issue = describeBuildIssue({ kind: "crashed", message: "spawn latexmk ENOENT" });
    expect(issue).toEqual({
      kind: "blocked",
      buttonLabel: "Build blocked",
      summary: "Build blocked: latexmk is not installed",
      action: "Install MacTeX or TeX Live and ensure it is on PATH, then recompile. Source edits still autosave, but the PDF is unverified.",
      pdfNotice: "Preview unavailable until latexmk is installed. Your LaTeX edits are still saved on disk.",
      missingTool: "latexmk",
      detail: "spawn latexmk ENOENT",
    });
  });
});
