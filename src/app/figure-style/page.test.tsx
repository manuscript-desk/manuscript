// @vitest-environment jsdom
import "@/test/dom";

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFigureStyle, STYLE_JSON_REL } from "@/lib/figure-style/service";

vi.mock("@/components/site-header", () => ({
  SiteHeader: ({ crumbs }: { crumbs: Array<{ label: string }> }) => (
    <header>{crumbs.map((c) => c.label).join(" / ")}</header>
  ),
}));

import FigureStylePage from "./page";

const roots: string[] = [];
const previousRoot = process.env.MANUSCRIPT_ROOT;

async function setupRoot(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "manuscript-fig-page-"));
  roots.push(dir);
  await fs.mkdir(path.join(dir, "figures"), { recursive: true });
  process.env.MANUSCRIPT_ROOT = dir;
  return dir;
}

afterEach(async () => {
  vi.restoreAllMocks();
  if (previousRoot === undefined) delete process.env.MANUSCRIPT_ROOT;
  else process.env.MANUSCRIPT_ROOT = previousRoot;
  while (roots.length) {
    await fs.rm(roots.pop()!, { recursive: true, force: true });
  }
});

describe("FigureStylePage", () => {
  it("renders the Nature seed specimen and inline alert without throwing when figures/style.json is corrupt", async () => {
    const root = await setupRoot();
    await fs.writeFile(path.join(root, STYLE_JSON_REL), "{not valid json", "utf8");

    const element = await FigureStylePage();
    render(element);

    expect(screen.getByRole("img", { name: /Live figure specimen using Nature Portfolio/ })).toBeTruthy();
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("figures/style.json is not valid JSON.");
    expect(alert.textContent).toContain("without a conflict check");

    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ spec: (await readFigureStyle(await setupRoot())).spec, revision: "rev-fixed", seeded: false }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Save Nature seed" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const sent = JSON.parse(String(fetchMock.mock.calls[0][1]?.body)) as Record<string, unknown>;
    expect("base" in sent).toBe(false);
  });

  it("passes the seeded revision so the first save sends base and cannot silently clobber concurrent writes", async () => {
    const root = await setupRoot();
    const seeded = await readFigureStyle(root);
    expect(seeded.seeded).toBe(true);

    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ spec: seeded.spec, revision: seeded.revision, seeded: false }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    const element = await FigureStylePage();
    render(element);

    fireEvent.click(screen.getByRole("button", { name: "Save Nature seed" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const sent = JSON.parse(String(fetchMock.mock.calls[0][1]?.body)) as { base?: string };
    expect(sent.base).toBe(seeded.revision);
  });
});
