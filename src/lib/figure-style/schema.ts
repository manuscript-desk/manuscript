import { z } from "zod";

const hexColor = z.string().regex(/^#[0-9A-Fa-f]{6}$/, "Use a 6-digit hex colour such as #0072B2.");

// Refuse control, format, surrogate, private-use, unassigned, line/paragraph separators,
// default-ignorable code points and any non-ASCII whitespace/separator.
export const FORBIDDEN_SINGLE_LINE_RE = /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]|(?! )\p{Z}/u;
export const FONT_FORBIDDEN_RE = /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}#:,]|(?! )\p{Z}/u;
export const FORBIDDEN_NOTES_RE = /(?![\n\t])[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]|(?! )\p{Z}/u;

const safeText = (label: string, max: number, min = 0) => {
  const base = min > 0 ? z.string().trim().min(min).max(max) : z.string().trim().max(max);
  return base.refine((value) => !FORBIDDEN_SINGLE_LINE_RE.test(value), {
    message: `${label} must not contain control, invisible or non-ASCII separator characters.`,
  });
};

const safeNotes = z
  .string()
  .max(2000)
  .refine((value) => !FORBIDDEN_NOTES_RE.test(value), {
    message: "Custom notes may use plain text, LF and TAB only; control, invisible and non-ASCII separator characters are refused.",
  });

const fontFamilyEntry = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .refine((value) => !FONT_FORBIDDEN_RE.test(value), {
    message: "Font names must not contain control, invisible, non-ASCII separator characters, #, :, or commas.",
  });

export const SEQUENTIAL_COLORMAPS = ["viridis", "cividis", "magma", "plasma", "mako"] as const;
export const DIVERGING_COLORMAPS = ["RdBu_r", "PuOr_r", "BrBG", "coolwarm"] as const;
export const PREFERRED_FORMATS = ["pdf", "svg", "eps", "png"] as const;
export const PRESET_IDS = ["nature", "nature-npg", "academic-thesis", "custom"] as const;

export const FigureStyleSchema = z.strictObject({
  version: z.literal(1),
  preset: z.enum(PRESET_IDS),
  name: safeText("Name", 80, 1),
  description: safeText("Description", 400),
  dimensions: z
    .strictObject({
      unit: z.literal("mm"),
      singleColumnMm: z.number().min(40).max(160),
      oneAndHalfColumnMm: z.number().min(80).max(200),
      doubleColumnMm: z.number().min(110).max(240),
      maxHeightMm: z.number().min(60).max(260),
      defaultAspectRatio: z.number().min(0.25).max(2),
    })
    .refine(
      (d) => d.singleColumnMm <= d.oneAndHalfColumnMm && d.oneAndHalfColumnMm <= d.doubleColumnMm,
      "Column widths must be ordered single <= 1.5-column <= double.",
    ),
  typography: z.strictObject({
    fontFamily: z.array(fontFamilyEntry).min(1).max(6),
    axisLabelPt: z.number().min(4).max(14),
    tickLabelPt: z.number().min(4).max(12),
    legendPt: z.number().min(4).max(12),
    annotationPt: z.number().min(4).max(12),
    titlePt: z.number().min(5).max(16),
    panelLabelPt: z.number().min(6).max(14),
    panelLabelWeight: z.enum(["bold", "normal"]),
    panelLabelCase: z.enum(["lowercase", "uppercase"]),
    embedFonts: z.boolean(),
  }),
  strokes: z.strictObject({
    axisLinePt: z.number().min(0.2).max(2.5),
    dataLinePt: z.number().min(0.4).max(3.5),
    gridLinePt: z.number().min(0.15).max(1.5),
    tickWidthPt: z.number().min(0.2).max(2),
    tickLengthPt: z.number().min(1).max(8),
    tickDirection: z.enum(["out", "in"]),
    minorTicks: z.boolean(),
    spines: z.strictObject({
      top: z.boolean(),
      right: z.boolean(),
      bottom: z.boolean(),
      left: z.boolean(),
    }),
    grid: z.enum(["none", "y", "xy"]),
  }),
  palette: z.strictObject({
    name: safeText("Palette name", 60, 1),
    colorblindSafe: z.boolean(),
    grayscaleSafe: z.boolean(),
    categorical: z.array(hexColor).min(3).max(12),
    sequential: z.enum(SEQUENTIAL_COLORMAPS),
    diverging: z.enum(DIVERGING_COLORMAPS),
    background: hexColor,
    foreground: hexColor,
    muted: hexColor,
  }),
  export: z.strictObject({
    preferredFormat: z.enum(PREFERRED_FORMATS),
    rasterDpi: z.number().int().min(150).max(1200),
    lineArtDpi: z.number().int().min(300).max(1200),
    colorMode: z.enum(["RGB", "CMYK"]),
    tightLayout: z.boolean(),
  }),
  conventions: z.strictObject({
    showIndividualPoints: z.boolean(),
    errorBarDefinitionRequired: z.boolean(),
    avoidDualAxes: z.boolean(),
    directLabelingPreferred: z.boolean(),
    legendFrame: z.boolean(),
    customNotes: safeNotes,
  }),
});

export type FigureStyleSpec = z.infer<typeof FigureStyleSchema>;
export type PresetId = Exclude<FigureStyleSpec["preset"], "custom">;

export interface PalettePreset {
  id: string;
  name: string;
  colorblindSafe: boolean;
  grayscaleSafe: boolean;
  colors: string[];
  note: string;
}

export const PALETTE_PRESETS: readonly PalettePreset[] = [
  {
    id: "okabe-ito",
    name: "Okabe-Ito",
    colorblindSafe: true,
    grayscaleSafe: true,
    colors: ["#0072B2", "#D55E00", "#009E73", "#CC79A7", "#E69F00", "#56B4E9", "#000000"],
    note: "Recommended by Nature for colour-blind accessibility across categorical series.",
  },
  {
    id: "nature-npg",
    name: "Nature NPG",
    colorblindSafe: false,
    grayscaleSafe: false,
    colors: ["#3C5488", "#E64B35", "#00A087", "#4DBBD5", "#F39B7F", "#8491B4", "#91D1C2"],
    note: "Classic Nature Publishing Group editorial palette; pair with distinct markers for colour-blind readers.",
  },
  {
    id: "tol-muted",
    name: "Tol Muted",
    colorblindSafe: true,
    grayscaleSafe: true,
    colors: ["#332288", "#88CCEE", "#44AA99", "#117733", "#999933", "#DDCC77", "#CC6677", "#882255"],
    note: "Paul Tol's qualitative scheme for up to eight classes without red-green ambiguity.",
  },
];

export const NATURE_STYLE: FigureStyleSpec = {
  version: 1,
  preset: "nature",
  name: "Nature Portfolio",
  description:
    "Seeded from Nature Portfolio artwork guidelines: 89 mm and 183 mm column widths, 5 to 7 pt Helvetica or Arial text, 8 pt bold lowercase panel labels, thin vector strokes, no chart junk, and colour-blind-safe palettes.",
  dimensions: {
    unit: "mm",
    singleColumnMm: 89,
    oneAndHalfColumnMm: 120,
    doubleColumnMm: 183,
    maxHeightMm: 170,
    defaultAspectRatio: 0.72,
  },
  typography: {
    fontFamily: ["Helvetica", "Arial", "DejaVu Sans"],
    axisLabelPt: 7,
    tickLabelPt: 6,
    legendPt: 6,
    annotationPt: 6,
    titlePt: 7,
    panelLabelPt: 8,
    panelLabelWeight: "bold",
    panelLabelCase: "lowercase",
    embedFonts: true,
  },
  strokes: {
    axisLinePt: 0.5,
    dataLinePt: 1.0,
    gridLinePt: 0.35,
    tickWidthPt: 0.5,
    tickLengthPt: 2.5,
    tickDirection: "out",
    minorTicks: false,
    spines: {
      top: false,
      right: false,
      bottom: true,
      left: true,
    },
    grid: "none",
  },
  palette: {
    name: "Okabe-Ito",
    colorblindSafe: true,
    grayscaleSafe: true,
    categorical: ["#0072B2", "#D55E00", "#009E73", "#CC79A7", "#E69F00", "#56B4E9", "#000000"],
    sequential: "viridis",
    diverging: "RdBu_r",
    background: "#FFFFFF",
    foreground: "#111111",
    muted: "#595959",
  },
  export: {
    preferredFormat: "pdf",
    rasterDpi: 450,
    lineArtDpi: 600,
    colorMode: "RGB",
    tightLayout: true,
  },
  conventions: {
    showIndividualPoints: true,
    errorBarDefinitionRequired: true,
    avoidDualAxes: true,
    directLabelingPreferred: true,
    legendFrame: false,
    customNotes:
      "Design every figure at exact print dimensions so LaTeX never rescales fonts. Report exact n, statistical test and error bar definition in the caption. Aggregate counts only (minimum cell size 5; never plot subject or session identifiers).",
  },
};

export const STYLE_PRESETS: Readonly<Record<PresetId, FigureStyleSpec>> = {
  nature: NATURE_STYLE,
  "nature-npg": {
    ...NATURE_STYLE,
    preset: "nature-npg",
    name: "Nature NPG (Editorial Palette)",
    description:
      "Nature Portfolio geometry, typography and stroke weights paired with the classic Nature Publishing Group palette. Combine hues with distinct line dashes or markers so panels remain readable in greyscale.",
    palette: {
      ...NATURE_STYLE.palette,
      name: "Nature NPG",
      colorblindSafe: false,
      grayscaleSafe: false,
      categorical: ["#3C5488", "#E64B35", "#00A087", "#4DBBD5", "#F39B7F", "#8491B4", "#91D1C2"],
    },
  },
  "academic-thesis": {
    ...NATURE_STYLE,
    preset: "academic-thesis",
    name: "Academic Thesis (A4)",
    description:
      "Adapted from Nature's visual discipline to an A4 academic thesis LaTeX text width (150 mm full width, 72 mm half width) with slightly larger 7 to 8 pt labels for thesis reading comfort.",
    dimensions: {
      unit: "mm",
      singleColumnMm: 72,
      oneAndHalfColumnMm: 112,
      doubleColumnMm: 150,
      maxHeightMm: 200,
      defaultAspectRatio: 0.68,
    },
    typography: {
      ...NATURE_STYLE.typography,
      axisLabelPt: 8,
      tickLabelPt: 7,
      legendPt: 7,
      annotationPt: 7,
      titlePt: 8.5,
      panelLabelPt: 9,
    },
    strokes: {
      ...NATURE_STYLE.strokes,
      axisLinePt: 0.6,
      dataLinePt: 1.15,
      tickWidthPt: 0.6,
      tickLengthPt: 3,
    },
  },
};

export function presetStyle(id: PresetId): FigureStyleSpec {
  return structuredClone(STYLE_PRESETS[id]);
}

export interface StyleCheck {
  id: string;
  severity: "pass" | "warn";
  label: string;
  detail: string;
}

export function checkNatureCompliance(spec: FigureStyleSpec): StyleCheck[] {
  const checks: StyleCheck[] = [];
  const textSizes = [spec.typography.axisLabelPt, spec.typography.tickLabelPt, spec.typography.legendPt, spec.typography.annotationPt];
  const minText = Math.min(...textSizes);
  const maxText = Math.max(...textSizes);
  checks.push({
    id: "text-size",
    severity: minText >= 5 && maxText <= 7 ? "pass" : "warn",
    label: "Final print text size (5–7 pt)",
    detail:
      minText >= 5 && maxText <= 7
        ? `All label sizes stay within ${minText}–${maxText} pt.`
        : `Label range is ${minText}–${maxText} pt; Nature asks for 5–7 pt at final print width.`,
  });

  const panelOk =
    spec.typography.panelLabelPt === 8 &&
    spec.typography.panelLabelWeight === "bold" &&
    spec.typography.panelLabelCase === "lowercase";
  checks.push({
    id: "panel-labels",
    severity: panelOk ? "pass" : "warn",
    label: "Panel labels (8 pt bold lowercase)",
    detail: panelOk
      ? "Matches Nature's 8 pt bold lowercase a, b, c convention."
      : `Current setting is ${spec.typography.panelLabelPt} pt ${spec.typography.panelLabelWeight} ${spec.typography.panelLabelCase}.`,
  });

  const dimensionFailures = [
    spec.dimensions.singleColumnMm > 89 &&
      `singleColumnMm: ${spec.dimensions.singleColumnMm} mm exceeds Nature's 89 mm single-column limit`,
    spec.dimensions.doubleColumnMm > 183 &&
      `doubleColumnMm: ${spec.dimensions.doubleColumnMm} mm exceeds Nature's 183 mm double-column limit`,
    spec.dimensions.maxHeightMm > 170 &&
      `maxHeightMm: ${spec.dimensions.maxHeightMm} mm exceeds Nature's 170 mm height limit`,
  ].filter((message): message is string => message !== false);
  checks.push({
    id: "dimensions",
    severity: dimensionFailures.length === 0 ? "pass" : "warn",
    label: "Column geometry (<= 89 / 183 mm, height <= 170 mm)",
    detail:
      dimensionFailures.length === 0
        ? `${spec.dimensions.singleColumnMm} mm single, ${spec.dimensions.doubleColumnMm} mm double, max height ${spec.dimensions.maxHeightMm} mm.`
        : `${dimensionFailures.join("; ")}.`,
  });

  const strokeOk = spec.strokes.axisLinePt >= 0.25 && spec.strokes.axisLinePt <= 1 && spec.strokes.dataLinePt <= 1.5;
  checks.push({
    id: "strokes",
    severity: strokeOk ? "pass" : "warn",
    label: "Line weights (0.25–1 pt axes)",
    detail: strokeOk
      ? `Axis ${spec.strokes.axisLinePt} pt, data ${spec.strokes.dataLinePt} pt.`
      : `Axis ${spec.strokes.axisLinePt} pt or data ${spec.strokes.dataLinePt} pt sits outside Nature's fine-line band.`,
  });

  const vectorOk = spec.export.preferredFormat === "pdf" || spec.export.preferredFormat === "eps" || spec.export.preferredFormat === "svg";
  checks.push({
    id: "vector-fonts",
    severity: vectorOk && spec.typography.embedFonts ? "pass" : "warn",
    label: "Editable vector output with embedded fonts",
    detail:
      vectorOk && spec.typography.embedFonts
        ? `${spec.export.preferredFormat.toUpperCase()} export with TrueType 42 font embedding.`
        : "Use PDF/EPS/SVG with embedFonts enabled so text remains editable.",
  });

  checks.push({
    id: "accessibility",
    severity: spec.palette.colorblindSafe && spec.palette.grayscaleSafe ? "pass" : "warn",
    label: "Colour-blind and greyscale safety",
    detail:
      spec.palette.colorblindSafe && spec.palette.grayscaleSafe
        ? `${spec.palette.name} with ${spec.palette.sequential} sequential colormap.`
        : "Palette is not marked both colour-blind and greyscale safe; pair colours with distinct markers or dashes.",
  });

  return checks;
}

const MM_PER_INCH = 25.4;
const mmToIn = (mm: number) => (mm / MM_PER_INCH).toFixed(4);

// matplotlib rc files treat an unquoted '#' as a comment start, so hex colours must omit the prefix.
function mplHex(hex: string): string {
  const parsed = hexColor.safeParse(hex);
  if (!parsed.success) {
    throw new Error(`Invalid hex colour in figure style: ${hex}`);
  }
  return parsed.data.slice(1);
}

export function renderMplStyle(spec: FigureStyleSpec): string {
  if (!spec.name.trim() || FORBIDDEN_SINGLE_LINE_RE.test(spec.name)) {
    throw new Error("Figure style name must not contain control, invisible or non-ASCII separator characters.");
  }
  for (const font of spec.typography.fontFamily) {
    if (!font.trim() || FONT_FORBIDDEN_RE.test(font)) {
      throw new Error(`Invalid font family entry for matplotlib rc: ${font}`);
    }
  }
  const bg = mplHex(spec.palette.background);
  const fg = mplHex(spec.palette.foreground);
  const cycle = spec.palette.categorical.map((c) => `'${mplHex(c)}'`).join(", ");
  const fonts = spec.typography.fontFamily.join(", ");
  const gridAxis = spec.strokes.grid === "none" ? "both" : spec.strokes.grid === "y" ? "y" : "both";
  const singleW = mmToIn(spec.dimensions.singleColumnMm);
  const singleH = mmToIn(spec.dimensions.singleColumnMm * spec.dimensions.defaultAspectRatio);

  return [
    `# Generated by Manuscript Figure Style (${spec.name})`,
    `# Source of truth: figures/style.json`,
    ``,
    `figure.figsize: ${singleW}, ${singleH}`,
    `figure.dpi: 150`,
    `figure.facecolor: ${bg}`,
    `figure.autolayout: False`,
    `figure.constrained_layout.use: ${spec.export.tightLayout ? "True" : "False"}`,
    ``,
    `savefig.format: ${spec.export.preferredFormat}`,
    `savefig.dpi: ${spec.export.rasterDpi}`,
    `savefig.facecolor: ${bg}`,
    `savefig.bbox: tight`,
    `savefig.pad_inches: 0.02`,
    ``,
    `font.family: sans-serif`,
    `font.sans-serif: ${fonts}`,
    `font.size: ${spec.typography.axisLabelPt}`,
    `axes.titlesize: ${spec.typography.titlePt}`,
    `axes.labelsize: ${spec.typography.axisLabelPt}`,
    `xtick.labelsize: ${spec.typography.tickLabelPt}`,
    `ytick.labelsize: ${spec.typography.tickLabelPt}`,
    `legend.fontsize: ${spec.typography.legendPt}`,
    `pdf.fonttype: ${spec.typography.embedFonts ? 42 : 3}`,
    `ps.fonttype: ${spec.typography.embedFonts ? 42 : 3}`,
    `svg.fonttype: ${spec.typography.embedFonts ? "none" : "path"}`,
    ``,
    `text.color: ${fg}`,
    `axes.facecolor: ${bg}`,
    `axes.edgecolor: ${fg}`,
    `axes.labelcolor: ${fg}`,
    `axes.linewidth: ${spec.strokes.axisLinePt}`,
    `axes.spines.top: ${spec.strokes.spines.top ? "True" : "False"}`,
    `axes.spines.right: ${spec.strokes.spines.right ? "True" : "False"}`,
    `axes.spines.bottom: ${spec.strokes.spines.bottom ? "True" : "False"}`,
    `axes.spines.left: ${spec.strokes.spines.left ? "True" : "False"}`,
    `axes.grid: ${spec.strokes.grid !== "none" ? "True" : "False"}`,
    `axes.grid.axis: ${gridAxis}`,
    `grid.linewidth: ${spec.strokes.gridLinePt}`,
    `grid.alpha: 0.35`,
    `axes.prop_cycle: cycler('color', [${cycle}])`,
    ``,
    `lines.linewidth: ${spec.strokes.dataLinePt}`,
    `lines.markersize: 3.5`,
    `patch.linewidth: ${spec.strokes.axisLinePt}`,
    ``,
    `xtick.color: ${fg}`,
    `ytick.color: ${fg}`,
    `xtick.direction: ${spec.strokes.tickDirection}`,
    `ytick.direction: ${spec.strokes.tickDirection}`,
    `xtick.major.width: ${spec.strokes.tickWidthPt}`,
    `ytick.major.width: ${spec.strokes.tickWidthPt}`,
    `xtick.major.size: ${spec.strokes.tickLengthPt}`,
    `ytick.major.size: ${spec.strokes.tickLengthPt}`,
    `xtick.minor.visible: ${spec.strokes.minorTicks ? "True" : "False"}`,
    `ytick.minor.visible: ${spec.strokes.minorTicks ? "True" : "False"}`,
    ``,
    `legend.frameon: ${spec.conventions.legendFrame ? "True" : "False"}`,
    `legend.handlelength: 1.4`,
    `legend.borderaxespad: 0.3`,
    `image.cmap: ${spec.palette.sequential}`,
    ``,
  ].join("\n");
}

export function renderPythonHelper(spec: FigureStyleSpec): string {
  const panelTransform = spec.typography.panelLabelCase === "lowercase" ? "label.lower()" : "label.upper()";
  return [
    `from pathlib import Path`,
    `import matplotlib.pyplot as plt`,
    ``,
    `MM_TO_IN = 1.0 / 25.4`,
    `SINGLE_COL_IN = ${spec.dimensions.singleColumnMm} * MM_TO_IN`,
    `ONE_HALF_COL_IN = ${spec.dimensions.oneAndHalfColumnMm} * MM_TO_IN`,
    `DOUBLE_COL_IN = ${spec.dimensions.doubleColumnMm} * MM_TO_IN`,
    `MAX_HEIGHT_IN = ${spec.dimensions.maxHeightMm} * MM_TO_IN`,
    `PALETTE = ${JSON.stringify(spec.palette.categorical)}`,
    ``,
    `def apply_thesis_style(style_path: Path = Path("figures/style.mplstyle")) -> None:`,
    `    plt.style.use(str(style_path))`,
    ``,
    `def add_panel_label(ax, label: str, x: float = -0.14, y: float = 1.06) -> None:`,
    `    ax.text(`,
    `        x, y, ${panelTransform},`,
    `        transform=ax.transAxes,`,
    `        fontsize=${spec.typography.panelLabelPt},`,
    `        fontweight=${JSON.stringify(spec.typography.panelLabelWeight)},`,
    `        va="top", ha="left",`,
    `    )`,
    ``,
  ].join("\n");
}

export function renderAgentSummary(spec: FigureStyleSpec): string {
  const spines = (["top", "right", "bottom", "left"] as const)
    .filter((side) => spec.strokes.spines[side])
    .join(", ");
  const formattedNotes = spec.conventions.customNotes
    ? spec.conventions.customNotes.replace(/\r?\n/g, "\n  ")
    : "";
  return [
    `Figure style: ${spec.name} (preset: ${spec.preset})`,
    `Widths: single ${spec.dimensions.singleColumnMm} mm, 1.5-col ${spec.dimensions.oneAndHalfColumnMm} mm, double ${spec.dimensions.doubleColumnMm} mm, max height ${spec.dimensions.maxHeightMm} mm.`,
    `Fonts: ${spec.typography.fontFamily.join(" / ")}; axis ${spec.typography.axisLabelPt} pt, ticks ${spec.typography.tickLabelPt} pt, legend ${spec.typography.legendPt} pt, panel labels ${spec.typography.panelLabelPt} pt ${spec.typography.panelLabelWeight} ${spec.typography.panelLabelCase}; embedFonts=${spec.typography.embedFonts}.`,
    `Strokes: axis ${spec.strokes.axisLinePt} pt, data ${spec.strokes.dataLinePt} pt, ticks ${spec.strokes.tickDirection} (${spec.strokes.tickLengthPt} pt), spines [${spines}], grid ${spec.strokes.grid}.`,
    `Palette (${spec.palette.name}): categorical ${spec.palette.categorical.join(", ")}; sequential ${spec.palette.sequential}; diverging ${spec.palette.diverging}.`,
    `Export: ${spec.export.preferredFormat} (${spec.export.colorMode}, raster ${spec.export.rasterDpi} DPI, line art ${spec.export.lineArtDpi} DPI).`,
    `Rules: showIndividualPoints=${spec.conventions.showIndividualPoints}, errorBarDefinitionRequired=${spec.conventions.errorBarDefinitionRequired}, avoidDualAxes=${spec.conventions.avoidDualAxes}, directLabelingPreferred=${spec.conventions.directLabelingPreferred}, legendFrame=${spec.conventions.legendFrame}.`,
    formattedNotes ? `Notes: ${formattedNotes}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}
