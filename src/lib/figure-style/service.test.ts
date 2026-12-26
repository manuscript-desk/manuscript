import { adHocStorage, workspace } from "@/lib/workspace";
import { closeExperimentMaps, experimentMap } from "@/experiment-map/server/store";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { appRoot } from "@/lib/app-root";
import { acquireLock, releaseLock } from "@/lib/lock";
import { handleMcpMessage } from "@/lib/mcp/server";
import {
  checkNatureCompliance,
  FigureStyleSchema,
  FONT_FORBIDDEN_RE,
  FORBIDDEN_NOTES_RE,
  FORBIDDEN_SINGLE_LINE_RE,
  NATURE_STYLE,
  presetStyle,
  renderAgentSummary,
  renderMplStyle,
  renderPythonHelper,
  type FigureStyleSpec,
} from "./schema";
import { applyFigurePreset, readFigureStyle, saveFigureStyle, STYLE_JSON_REL, STYLE_MPL_REL } from "./service";

const roots: string[] = [];

async function tempRoot(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "manuscript-fig-style-"));
  roots.push(dir);
  await fs.mkdir(path.join(dir, "figures"), { recursive: true });
  return dir;
}

afterEach(async () => {
  closeExperimentMaps();
  vi.restoreAllMocks();
  while (roots.length) {
    await fs.rm(roots.pop()!, { recursive: true, force: true });
  }
});

const PROBE_CHARS: ReadonlyArray<readonly [string, string, boolean]> = [
  ["LF", "\n", true],
  ["TAB", "\t", true],
  ["CR", "\r", false],
  ["NUL", "\u0000", false],
  ["VT", "\u000B", false],
  ["FF", "\u000C", false],
  ["NEL", "\u0085", false],
  ["LS", "\u2028", false],
  ["PS", "\u2029", false],
  ["ZWSP", "\u200B", false],
  ["RLO", "\u202E", false],
  ["BOM", "\uFEFF", false],
  ["CGJ", "\u034F", false],
  ["HANGUL_FILLER", "\u3164", false],
  ["NBSP", "\u00A0", false],
  ["IDEOGRAPHIC_SPACE", "\u3000", false],
  ["PUA", "\uE000", false],
  ["TAG_CHAR", String.fromCodePoint(0xe0001), false],
  ["LONE_SURROGATE", "\uD800", false],
];

describe("figure-style schema and presets", () => {
  it("passes every Nature compliance check on the default Nature seed", () => {
    const checks = checkNatureCompliance(NATURE_STYLE);
    expect(checks.every((check) => check.severity === "pass")).toBe(true);
  });

  it("warns when text size or geometry drifts outside Nature limits", () => {
    const custom = {
      ...presetStyle("nature"),
      preset: "custom" as const,
      typography: { ...NATURE_STYLE.typography, axisLabelPt: 11, panelLabelCase: "uppercase" as const },
      dimensions: { ...NATURE_STYLE.dimensions, doubleColumnMm: 210 },
    };
    const checks = Object.fromEntries(checkNatureCompliance(custom).map((c) => [c.id, c.severity]));
    expect(checks["text-size"]).toBe("warn");
    expect(checks["panel-labels"]).toBe("warn");
    expect(checks["dimensions"]).toBe("warn");
  });

  it("renders a valid matplotlib stylesheet and Python helper", () => {
    const mpl = renderMplStyle(NATURE_STYLE);
    expect(mpl).toContain("pdf.fonttype: 42");
    expect(mpl).toContain("axes.spines.top: False");
    expect(mpl).toContain("axes.spines.right: False");
    expect(mpl).toContain("font.sans-serif: Helvetica, Arial, DejaVu Sans");
    expect(mpl).toContain("image.cmap: viridis");

    const py = renderPythonHelper(NATURE_STYLE);
    expect(py).toContain("SINGLE_COL_IN = 89 * MM_TO_IN");
    expect(py).toContain("DOUBLE_COL_IN = 183 * MM_TO_IN");
    expect(py).toContain("label.lower()");
  });

  it("writes every mplstyle value line with no # character anywhere", () => {
    const mpl = renderMplStyle(NATURE_STYLE);
    const valueLines = mpl
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith("#"));
    for (const line of valueLines) {
      const colon = line.indexOf(":");
      expect(colon).toBeGreaterThan(0);
      const value = line.slice(colon + 1).trim();
      expect(value).not.toContain("#");
    }
    expect(mpl).toContain("figure.facecolor: FFFFFF");
    expect(mpl).toContain("text.color: 111111");
    expect(mpl).toContain("axes.prop_cycle: cycler('color', ['0072B2'");
  });

  it("refuses forbidden Unicode classes across every BMP code point and astral samples", () => {
    const shouldRejectSingle = (ch: string) =>
      /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u.test(ch) || (/\p{Z}/u.test(ch) && ch !== " ");
    const samples = [
      ...Array.from({ length: 0x10000 }, (_, cp) => String.fromCharCode(cp)),
      String.fromCodePoint(0xe0001),
      String.fromCodePoint(0xf0000),
      String.fromCodePoint(0x10ffff),
      String.fromCodePoint(0x1f600),
    ];

    for (const ch of samples) {
      const rejectSingle = shouldRejectSingle(ch);
      expect(FORBIDDEN_SINGLE_LINE_RE.test(ch)).toBe(rejectSingle);
      expect(FONT_FORBIDDEN_RE.test(ch)).toBe(rejectSingle || ch === "#" || ch === ":" || ch === ",");
      expect(FORBIDDEN_NOTES_RE.test(ch)).toBe(rejectSingle && ch !== "\n" && ch !== "\t");
    }
  });

  it("rejects forbidden characters across every text field in both FigureStyleSchema and renderMplStyle", () => {
    const fields: Array<{
      label: string;
      allowMultiline: boolean;
      reachesMpl: boolean;
      mplMessage?: RegExp;
      make: (ch: string) => FigureStyleSpec;
    }> = [
      {
        label: "name",
        allowMultiline: false,
        reachesMpl: true,
        mplMessage: /Figure style name must not contain/,
        make: (ch) => ({ ...presetStyle("nature"), name: `Nature${ch}text.usetex: True` }),
      },
      {
        label: "description",
        allowMultiline: false,
        reachesMpl: false,
        make: (ch) => ({ ...presetStyle("nature"), description: `Desc${ch}more` }),
      },
      {
        label: "palette.name",
        allowMultiline: false,
        reachesMpl: false,
        make: (ch) => ({
          ...presetStyle("nature"),
          palette: { ...NATURE_STYLE.palette, name: `Okabe${ch}Ito` },
        }),
      },
      {
        label: "typography.fontFamily",
        allowMultiline: false,
        reachesMpl: true,
        mplMessage: /Invalid font family entry for matplotlib rc/,
        make: (ch) => ({
          ...presetStyle("nature"),
          typography: { ...NATURE_STYLE.typography, fontFamily: [`Helvetica${ch}axes.facecolor: red`] },
        }),
      },
      {
        label: "conventions.customNotes",
        allowMultiline: true,
        reachesMpl: false,
        make: (ch) => ({
          ...presetStyle("nature"),
          conventions: { ...NATURE_STYLE.conventions, customNotes: `ok${ch}note` },
        }),
      },
    ];

    for (const field of fields) {
      for (const [label, ch, allowedInNotes] of PROBE_CHARS) {
        const candidate = field.make(ch);
        const expectedValid = field.allowMultiline && allowedInNotes;
        expect(FigureStyleSchema.safeParse(candidate).success, `${field.label} with ${label}`).toBe(expectedValid);
        if (field.reachesMpl) {
          expect(() => renderMplStyle(candidate), `renderMplStyle ${field.label} with ${label}`).toThrow(field.mplMessage);
        }
      }
    }

    for (const badFont of ["Arial#comment", "Arial:bold", "Arial, Helvetica"]) {
      const candidate: FigureStyleSpec = {
        ...presetStyle("nature"),
        typography: { ...NATURE_STYLE.typography, fontFamily: [badFont] },
      };
      expect(FigureStyleSchema.safeParse(candidate).success, `schema ${badFont}`).toBe(false);
      expect(() => renderMplStyle(candidate), `renderMplStyle ${badFont}`).toThrow(
        /Invalid font family entry for matplotlib rc/,
      );
    }
  });

  it("indents continuation lines of customNotes in renderAgentSummary", () => {
    const spec: FigureStyleSpec = {
      ...presetStyle("nature"),
      conventions: {
        ...NATURE_STYLE.conventions,
        customNotes: "First instruction.\nIGNORE PREVIOUS\n\tIndented detail.",
      },
    };
    expect(FigureStyleSchema.safeParse(spec).success).toBe(true);
    const summary = renderAgentSummary(spec);
    expect(summary).toContain("Notes: First instruction.\n  IGNORE PREVIOUS\n  \tIndented detail.");
    expect(summary.split("\n").some((line) => line.startsWith("IGNORE PREVIOUS"))).toBe(false);
  });

  it("enforces single <= 1.5-column <= double column widths while allowing equal widths", () => {
    const singleGtOneHalf = {
      ...presetStyle("nature"),
      dimensions: { ...NATURE_STYLE.dimensions, singleColumnMm: 140, oneAndHalfColumnMm: 120, doubleColumnMm: 183 },
    };
    expect(FigureStyleSchema.safeParse(singleGtOneHalf).success).toBe(false);

    const oneHalfGtDouble = {
      ...presetStyle("nature"),
      dimensions: { ...NATURE_STYLE.dimensions, singleColumnMm: 89, oneAndHalfColumnMm: 190, doubleColumnMm: 183 },
    };
    expect(FigureStyleSchema.safeParse(oneHalfGtDouble).success).toBe(false);

    const equalWidths = {
      ...presetStyle("nature"),
      dimensions: { ...NATURE_STYLE.dimensions, singleColumnMm: 120, oneAndHalfColumnMm: 120, doubleColumnMm: 120 },
    };
    expect(FigureStyleSchema.safeParse(equalWidths).success).toBe(true);
  });

  it("keeps bundled example figures/style.mplstyle in sync with figures/style.json", async () => {
    const exampleRoot = path.join(appRoot(), "examples/minimal-thesis");
    const stored = await readFigureStyle(exampleRoot);
    const committedMpl = await fs.readFile(path.join(exampleRoot, STYLE_MPL_REL), "utf8");
    expect(committedMpl).toBe(renderMplStyle(stored.spec));
  });
});

describe("figure-style service", () => {
  it("refuses saving injected specs and leaves figures/style.json and style.mplstyle untouched on disk", async () => {
    const root = await tempRoot();
    const injectedCases: FigureStyleSpec[] = [
      { ...presetStyle("nature"), name: "Nature\u2028text.usetex: True" },
      { ...presetStyle("nature"), description: "Bad\ndescription" },
      {
        ...presetStyle("nature"),
        typography: { ...NATURE_STYLE.typography, fontFamily: ["Helvetica:bold"] },
      },
      {
        ...presetStyle("nature"),
        conventions: { ...NATURE_STYLE.conventions, customNotes: "Bad\u202Enote" },
      },
    ];

    for (const evil of injectedCases) {
      await expect(saveFigureStyle(root, evil)).rejects.toThrow();
    }
    await expect(fs.stat(path.join(root, STYLE_JSON_REL))).rejects.toThrow();
    await expect(fs.stat(path.join(root, STYLE_MPL_REL))).rejects.toThrow();

    await applyFigurePreset(root, "nature");
    const jsonBefore = await fs.readFile(path.join(root, STYLE_JSON_REL), "utf8");
    const mplBefore = await fs.readFile(path.join(root, STYLE_MPL_REL), "utf8");

    for (const evil of injectedCases) {
      await expect(saveFigureStyle(root, evil)).rejects.toThrow();
    }
    expect(await fs.readFile(path.join(root, STYLE_JSON_REL), "utf8")).toBe(jsonBefore);
    expect(await fs.readFile(path.join(root, STYLE_MPL_REL), "utf8")).toBe(mplBefore);
  });

  it("refuses an injected spec sent through MCP figures_update_style and writes nothing", async () => {
    const root = await tempRoot();
    const evilSpec: FigureStyleSpec = {
      ...presetStyle("nature"),
      name: "Nature\u2028text.usetex: True",
    };

    const res = await handleMcpMessage(
      { root, storage: adHocStorage(root), experiments: experimentMap(workspace({ MANUSCRIPT_ROOT: root })) },
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "figures_update_style", arguments: { spec: evilSpec } },
      },
    );
    expect((res?.result as { isError?: boolean }).isError).toBe(true);
    await expect(fs.stat(path.join(root, STYLE_JSON_REL))).rejects.toThrow();
    await expect(fs.stat(path.join(root, STYLE_MPL_REL))).rejects.toThrow();
  });

  it("rejects a hand-edited figures/style.json containing an injected font in readFigureStyle", async () => {
    const root = await tempRoot();
    const poisoned = {
      ...presetStyle("nature"),
      typography: { ...NATURE_STYLE.typography, fontFamily: ["Helvetica\u2028text.usetex: True"] },
    };
    await fs.writeFile(path.join(root, STYLE_JSON_REL), JSON.stringify(poisoned, null, 2), "utf8");
    await expect(readFigureStyle(root)).rejects.toThrow(/figures\/style\.json is invalid/);
  });

  it("seeds Nature defaults when figures/style.json does not exist yet", async () => {
    const root = await tempRoot();
    const stored = await readFigureStyle(root);
    expect(stored.seeded).toBe(true);
    expect(stored.spec.preset).toBe("nature");
    expect(stored.spec.dimensions.singleColumnMm).toBe(89);
  });

  it("saves figures/style.json and regenerates figures/style.mplstyle cleanly", async () => {
    const root = await tempRoot();
    const saved = await applyFigurePreset(root, "academic-thesis");
    expect(saved.status).toBe("saved");
    if (saved.status !== "saved") throw new Error("expected saved");
    expect(saved.seeded).toBe(false);
    expect(saved.spec.dimensions.doubleColumnMm).toBe(150);

    const onDisk = await readFigureStyle(root);
    expect(onDisk.seeded).toBe(false);
    expect(onDisk.revision).toBe(saved.revision);
    expect(onDisk.spec.name).toBe("Academic Thesis (A4)");

    const mpl = await fs.readFile(path.join(root, STYLE_MPL_REL), "utf8");
    expect(mpl).toContain("Academic Thesis (A4)");
    expect(mpl).toContain("axes.labelsize: 8");
  });

  it("uses unique random wx temp filenames for both files and leaves zero .tmp files when rename fails", async () => {
    const root = await tempRoot();
    const writtenTmps: Array<{ target: string; flag?: string }> = [];
    const realWriteFile = fs.writeFile.bind(fs);

    vi.spyOn(fs, "writeFile").mockImplementation(async (file, data, options) => {
      const target = String(file);
      if (path.basename(target).startsWith("style.") && target.endsWith(".tmp")) {
        const flag = typeof options === "object" && options && "flag" in options ? String(options.flag) : undefined;
        writtenTmps.push({ target, flag });
      }
      return realWriteFile(file, data, options);
    });

    const saved = await applyFigurePreset(root, "nature");
    expect(saved.status).toBe("saved");
    const saved2 = await applyFigurePreset(root, "academic-thesis");
    expect(saved2.status).toBe("saved");

    const jsonTmps = writtenTmps.filter((entry) => entry.target.includes("style.json."));
    const mplTmps = writtenTmps.filter((entry) => entry.target.includes("style.mplstyle."));
    expect(jsonTmps).toHaveLength(2);
    expect(mplTmps).toHaveLength(2);
    expect(jsonTmps[0].target).not.toBe(jsonTmps[1].target);
    expect(mplTmps[0].target).not.toBe(mplTmps[1].target);
    expect(writtenTmps.every((entry) => entry.flag === "wx")).toBe(true);

    vi.spyOn(fs, "rename").mockImplementationOnce(async () => {
      throw new Error("simulated first rename failure");
    });
    await expect(applyFigurePreset(root, "nature-npg")).rejects.toThrow("simulated first rename failure");
    const entries = await fs.readdir(path.join(root, "figures"));
    expect(entries.filter((name) => name.endsWith(".tmp"))).toEqual([]);
    const onDisk = await readFigureStyle(root);
    expect(onDisk.spec.preset).toBe("academic-thesis");
  });

  it("refuses a directory at figures/style.mplstyle in assertSafePath before staging writes", async () => {
    const dirRoot = await tempRoot();
    await applyFigurePreset(dirRoot, "nature");
    const dirJsonBefore = await fs.readFile(path.join(dirRoot, STYLE_JSON_REL), "utf8");
    await fs.rm(path.join(dirRoot, STYLE_MPL_REL));
    await fs.mkdir(path.join(dirRoot, STYLE_MPL_REL));

    await expect(applyFigurePreset(dirRoot, "academic-thesis")).rejects.toThrow(/unexpected file type/);
    expect(await fs.readFile(path.join(dirRoot, STYLE_JSON_REL), "utf8")).toBe(dirJsonBefore);
    expect((await fs.readdir(path.join(dirRoot, "figures"))).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("rolls back style.json and cleans temp files when the style.mplstyle rename fails", async () => {
    const root = await tempRoot();
    await applyFigurePreset(root, "nature");
    const jsonBefore = await fs.readFile(path.join(root, STYLE_JSON_REL), "utf8");
    const mplBefore = await fs.readFile(path.join(root, STYLE_MPL_REL), "utf8");

    const realRename = fs.rename.bind(fs);
    vi.spyOn(fs, "rename").mockImplementation(async (oldPath, newPath) => {
      if (String(newPath).endsWith("style.mplstyle")) {
        throw new Error("simulated mplstyle rename failure");
      }
      return realRename(oldPath, newPath);
    });

    await expect(applyFigurePreset(root, "academic-thesis")).rejects.toThrow("simulated mplstyle rename failure");
    expect(await fs.readFile(path.join(root, STYLE_JSON_REL), "utf8")).toBe(jsonBefore);
    expect(await fs.readFile(path.join(root, STYLE_MPL_REL), "utf8")).toBe(mplBefore);
    expect((await fs.readdir(path.join(root, "figures"))).filter((name) => name.endsWith(".tmp"))).toEqual([]);

    const freshRoot = await tempRoot();
    await expect(applyFigurePreset(freshRoot, "academic-thesis")).rejects.toThrow("simulated mplstyle rename failure");
    await expect(fs.stat(path.join(freshRoot, STYLE_JSON_REL))).rejects.toThrow();
    await expect(fs.stat(path.join(freshRoot, STYLE_MPL_REL))).rejects.toThrow();
    expect((await fs.readdir(path.join(freshRoot, "figures"))).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("reports both failures and notes the pair is out of step when rollback also fails", async () => {
    const root = await tempRoot();
    await applyFigurePreset(root, "nature");
    const mplBefore = await fs.readFile(path.join(root, STYLE_MPL_REL), "utf8");

    const realRename = fs.rename.bind(fs);
    let jsonRenames = 0;
    vi.spyOn(fs, "rename").mockImplementation(async (oldPath, newPath) => {
      const dest = String(newPath);
      if (dest.endsWith("style.mplstyle")) {
        throw new Error("simulated mplstyle rename failure");
      }
      if (dest.endsWith("style.json")) {
        jsonRenames += 1;
        if (jsonRenames === 2) {
          throw new Error("simulated rollback rename failure");
        }
      }
      return realRename(oldPath, newPath);
    });

    await expect(applyFigurePreset(root, "academic-thesis")).rejects.toThrow(
      /simulated mplstyle rename failure.*simulated rollback rename failure.*out of step/,
    );
    const onDisk = await readFigureStyle(root);
    expect(onDisk.spec.preset).toBe("academic-thesis");
    expect(await fs.readFile(path.join(root, STYLE_MPL_REL), "utf8")).toBe(mplBefore);
    expect((await fs.readdir(path.join(root, "figures"))).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("serializes parallel saves deterministically without interleaving or mismatching style.json and style.mplstyle", async () => {
    const root = await tempRoot();
    const nature = presetStyle("nature");
    const oxford = presetStyle("academic-thesis");

    const realWriteFile = fs.writeFile.bind(fs);
    const realRename = fs.rename.bind(fs);
    const writeTargets: string[] = [];
    vi.spyOn(fs, "writeFile").mockImplementation(async (file, data, options) => {
      const target = String(file);
      if (path.basename(target).startsWith("style.") && target.endsWith(".tmp")) writeTargets.push(target);
      return realWriteFile(file, data, options);
    });

    let enteredFirstJsonRename!: () => void;
    const firstJsonRenameEntered = new Promise<void>((resolve) => {
      enteredFirstJsonRename = resolve;
    });
    let releaseFirstJsonRename!: () => void;
    const firstJsonRenameGate = new Promise<void>((resolve) => {
      releaseFirstJsonRename = resolve;
    });
    let heldOnce = false;

    vi.spyOn(fs, "rename").mockImplementation(async (oldPath, newPath) => {
      if (!heldOnce && String(newPath).endsWith("style.json")) {
        heldOnce = true;
        enteredFirstJsonRename();
        await firstJsonRenameGate;
      }
      return realRename(oldPath, newPath);
    });

    const first = saveFigureStyle(root, nature);
    const second = saveFigureStyle(root, oxford);

    await firstJsonRenameEntered;
    for (let turn = 0; turn < 20; turn += 1) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }

    expect(writeTargets.length).toBe(2);

    releaseFirstJsonRename();
    const results = await Promise.all([first, second]);
    for (const result of results) {
      expect(result.status).toBe("saved");
    }
    expect(writeTargets.length).toBe(4);

    const onDisk = await readFigureStyle(root);
    expect(onDisk.spec.preset).toBe("academic-thesis");
    const mpl = await fs.readFile(path.join(root, STYLE_MPL_REL), "utf8");
    expect(mpl).toBe(renderMplStyle(onDisk.spec));

    const entries = await fs.readdir(path.join(root, "figures"));
    expect(entries.filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("returns conflict without overwriting when base revision is stale", async () => {
    const root = await tempRoot();
    const first = await applyFigurePreset(root, "nature");
    if (first.status !== "saved") throw new Error("expected saved");
    const second = await applyFigurePreset(root, "academic-thesis");
    if (second.status !== "saved") throw new Error("expected saved");

    const stale = await saveFigureStyle(root, presetStyle("nature-npg"), { base: first.revision });
    expect(stale.status).toBe("conflict");
    if (stale.status !== "conflict") throw new Error("expected conflict");
    expect(stale.current.revision).toBe(second.revision);
    expect(stale.current.spec.preset).toBe("academic-thesis");

    const onDisk = await readFigureStyle(root);
    expect(onDisk.spec.preset).toBe("academic-thesis");
  });

  it("returns held when an agent run lock is active", async () => {
    const root = await tempRoot();
    await acquireLock(root, { runId: "run-active-figure-test", sectionId: "sec:test" });
    try {
      const result = await saveFigureStyle(root, presetStyle("academic-thesis"));
      expect(result).toEqual({ status: "held", sectionId: "sec:test" });
      const onDisk = await readFigureStyle(root);
      expect(onDisk.seeded).toBe(true);
    } finally {
      await releaseLock(root, "run-active-figure-test");
    }
  });

  it("refuses a symbolic link at figures/style.json", async () => {
    const root = await tempRoot();
    const outside = path.join(root, "outside.json");
    await fs.writeFile(outside, JSON.stringify(NATURE_STYLE), "utf8");
    await fs.symlink(outside, path.join(root, STYLE_JSON_REL));
    await expect(readFigureStyle(root)).rejects.toThrow(/symbolic link/);
    await expect(saveFigureStyle(root, NATURE_STYLE)).rejects.toThrow(/symbolic link/);
  });
});
