import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { GET } from "../../app/api/headings/route";
import { loadThesis } from "./load";
import { filterSectionIndex, headingNodes } from "./headings";

it("lists depth zero through three with decoded titles, breadcrumbs and a conditional GET", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "headings-index-"));
  try {
    await fs.mkdir(path.join(root, "thesis/plans"), { recursive: true });
    await fs.mkdir(path.join(root, "thesis/prose"));
    await fs.writeFile(path.join(root, "thesis/main.tex"), "\\include{prose/one}\n");
    await fs.writeFile(path.join(root, "thesis/plans/one.tex"), "\\chapter{Results}\n\\section{Accuracy}\n\\subsection{Coverage}\n\\subsubsection{95\\% confidence}\n");
    await fs.writeFile(path.join(root, "thesis/prose/one.tex"), "\\chapter{Results}\n");
    vi.stubEnv("MANUSCRIPT_ROOT", root);
    const expected = headingNodes(await loadThesis(root)).map(({ choice }) => choice);
    expect(expected.map(({ depth, title }) => [depth, title])).toEqual([[0, "Results"], [1, "Accuracy"], [2, "Coverage"], [3, "95% confidence"]]);
    expect(expected.at(-1)?.trail).toEqual(["Results", "Accuracy", "Coverage"]);
    expect(filterSectionIndex(expected, "coverage confidence").map(({ title }) => title)).toEqual(["95% confidence"]);
    const request = (etag?: string) => new Request("http://localhost/api/headings", { headers: { host: "localhost", ...(etag ? { "if-none-match": etag } : {}) } });
    const response = await GET(request());
    expect(await response.json()).toEqual(expected);
    expect((await GET(request(response.headers.get("etag")!))).status).toBe(304);
  } finally {
    vi.unstubAllEnvs();
    await fs.rm(root, { recursive: true, force: true });
  }
});
