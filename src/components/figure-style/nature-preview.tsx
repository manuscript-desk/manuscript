"use client";

import type { FigureStyleSpec } from "@/lib/figure-style/schema";

const SEQUENTIAL_RAMPS: Readonly<Record<FigureStyleSpec["palette"]["sequential"], readonly string[]>> = {
  viridis: ["#440154", "#3B528B", "#21918C", "#5EC962", "#FDE725"],
  cividis: ["#00204D", "#414D6B", "#7C7B78", "#BCAF6F", "#FFEA46"],
  magma: ["#000004", "#51127C", "#B73779", "#FB8861", "#FCFDBF"],
  plasma: ["#0D0887", "#7E03A8", "#CC4778", "#F89540", "#F0F921"],
  mako: ["#0B0405", "#35264C", "#34709B", "#49B7A2", "#DEF5E5"],
};

const CURVE_A = [
  [0, 0.0],
  [0.08, 0.56],
  [0.18, 0.74],
  [0.32, 0.85],
  [0.5, 0.92],
  [0.72, 0.96],
  [1, 1.0],
] as const;

const CURVE_B = [
  [0, 0.0],
  [0.1, 0.42],
  [0.24, 0.62],
  [0.42, 0.75],
  [0.64, 0.85],
  [0.82, 0.93],
  [1, 1.0],
] as const;

const GROUP_POINTS = [
  { label: "Baseline", mean: 0.74, err: 0.05, pts: [0.68, 0.71, 0.74, 0.76, 0.78, 0.77] },
  { label: "EEG-FM", mean: 0.83, err: 0.04, pts: [0.79, 0.81, 0.83, 0.85, 0.86, 0.84] },
  { label: "Fusion", mean: 0.89, err: 0.03, pts: [0.85, 0.88, 0.89, 0.91, 0.9, 0.91] },
] as const;

const HEATMAP_VALUES = [
  [0.92, 0.14, 0.08, 0.05],
  [0.18, 0.84, 0.16, 0.09],
  [0.09, 0.21, 0.79, 0.17],
  [0.06, 0.11, 0.19, 0.88],
] as const;

function interpolateRamp(ramp: readonly string[], value: number): string {
  const clamped = Math.max(0, Math.min(1, value));
  const scaled = clamped * (ramp.length - 1);
  const index = Math.min(ramp.length - 2, Math.floor(scaled));
  const t = scaled - index;
  const parse = (hex: string) => [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];
  const a = parse(ramp[index]);
  const b = parse(ramp[index + 1]);
  const mix = a.map((v, i) => Math.round(v + (b[i] - v) * t));
  return `rgb(${mix[0]}, ${mix[1]}, ${mix[2]})`;
}

function panelGlyph(letter: string, mode: FigureStyleSpec["typography"]["panelLabelCase"]): string {
  return mode === "lowercase" ? letter.toLowerCase() : letter.toUpperCase();
}

export function NatureSpecimenPreview({
  spec,
  grayscale,
  column,
}: {
  spec: FigureStyleSpec;
  grayscale: boolean;
  column: "single" | "one-half" | "double";
}) {
  const font = spec.typography.fontFamily.join(", ");
  const scale = 1.35;
  const axisFont = spec.typography.axisLabelPt * scale;
  const tickFont = spec.typography.tickLabelPt * scale;
  const legendFont = spec.typography.legendPt * scale;
  const panelFont = spec.typography.panelLabelPt * scale;
  const axisStroke = spec.strokes.axisLinePt * scale;
  const dataStroke = spec.strokes.dataLinePt * scale;
  const tickStroke = spec.strokes.tickWidthPt * scale;
  const tickLen = spec.strokes.tickLengthPt * scale;
  const tickSign = spec.strokes.tickDirection === "in" ? -1 : 1;

  const fg = spec.palette.foreground;
  const bg = spec.palette.background;
  const muted = spec.palette.muted;
  const c0 = spec.palette.categorical[0] ?? "#0072B2";
  const c1 = spec.palette.categorical[1] ?? "#D55E00";
  const c2 = spec.palette.categorical[2] ?? "#009E73";
  const ramp = SEQUENTIAL_RAMPS[spec.palette.sequential];

  const widthMm =
    column === "single"
      ? spec.dimensions.singleColumnMm
      : column === "one-half"
        ? spec.dimensions.oneAndHalfColumnMm
        : spec.dimensions.doubleColumnMm;

  const toPoints = (
    data: readonly (readonly [number, number])[],
    x0: number,
    y0: number,
    w: number,
    h: number,
  ) => data.map(([x, y]) => `${(x0 + x * w).toFixed(1)},${(y0 + h - y * h).toFixed(1)}`).join(" ");

  const bandPolygon = (
    data: readonly (readonly [number, number])[],
    delta: number,
    x0: number,
    y0: number,
    w: number,
    h: number,
  ) => {
    const upper = data.map(([x, y]) => `${(x0 + x * w).toFixed(1)},${(y0 + h - Math.min(1, y + delta) * h).toFixed(1)}`);
    const lower = [...data]
      .reverse()
      .map(([x, y]) => `${(x0 + x * w).toFixed(1)},${(y0 + h - Math.max(0, y - delta) * h).toFixed(1)}`);
    return [...upper, ...lower].join(" ");
  };

  const renderAxes = (x: number, y: number, w: number, h: number) => (
    <g>
      {spec.strokes.grid !== "none" && (
        <g stroke={muted} strokeWidth={spec.strokes.gridLinePt * scale} opacity={0.3}>
          {[0.25, 0.5, 0.75].map((f) => (
            <line key={`gy-${f}`} x1={x} y1={y + h * (1 - f)} x2={x + w} y2={y + h * (1 - f)} />
          ))}
          {spec.strokes.grid === "xy" &&
            [0.25, 0.5, 0.75].map((f) => (
              <line key={`gx-${f}`} x1={x + w * f} y1={y} x2={x + w * f} y2={y + h} />
            ))}
        </g>
      )}
      {spec.strokes.spines.bottom && (
        <line x1={x} y1={y + h} x2={x + w} y2={y + h} stroke={fg} strokeWidth={axisStroke} />
      )}
      {spec.strokes.spines.left && (
        <line x1={x} y1={y} x2={x} y2={y + h} stroke={fg} strokeWidth={axisStroke} />
      )}
      {spec.strokes.spines.top && (
        <line x1={x} y1={y} x2={x + w} y2={y} stroke={fg} strokeWidth={axisStroke} />
      )}
      {spec.strokes.spines.right && (
        <line x1={x + w} y1={y} x2={x + w} y2={y + h} stroke={fg} strokeWidth={axisStroke} />
      )}
    </g>
  );

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>
          Specimen at <span className="tabular">{widthMm} mm</span> print width
          {grayscale ? " (greyscale proof)" : ""}
        </span>
        <span className="tabular">
          {spec.typography.fontFamily[0]} {spec.typography.axisLabelPt} pt · {spec.export.preferredFormat.toUpperCase()}
        </span>
      </div>
      <div
        className="overflow-hidden rounded-lg border bg-white p-3"
        style={{
          backgroundColor: bg,
          filter: grayscale ? "grayscale(100%)" : undefined,
        }}
      >
        <svg
          role="img"
          aria-label={`Live figure specimen using ${spec.name}`}
          viewBox="0 0 660 225"
          className="block h-auto w-full"
          style={{ fontFamily: font }}
        >
          <rect x={0} y={0} width={660} height={225} fill={bg} />

          <g>
            <text
              x={14}
              y={20}
              fill={fg}
              fontSize={panelFont}
              fontWeight={spec.typography.panelLabelWeight}
            >
              {panelGlyph("a", spec.typography.panelLabelCase)}
            </text>
            {renderAxes(44, 28, 152, 148)}
            <line x1={44} y1={176} x2={196} y2={28} stroke={muted} strokeWidth={axisStroke} strokeDasharray="3 3" opacity={0.6} />
            <polygon points={bandPolygon(CURVE_A, 0.04, 44, 28, 152, 148)} fill={c0} opacity={0.18} />
            <polygon points={bandPolygon(CURVE_B, 0.05, 44, 28, 152, 148)} fill={c1} opacity={0.16} />
            <polyline fill="none" stroke={c0} strokeWidth={dataStroke} points={toPoints(CURVE_A, 44, 28, 152, 148)} />
            <polyline fill="none" stroke={c1} strokeWidth={dataStroke} strokeDasharray="4 2" points={toPoints(CURVE_B, 44, 28, 152, 148)} />

            {[0, 0.5, 1].map((v) => {
              const tx = 44 + v * 152;
              const ty = 176 - v * 148;
              return (
                <g key={`t-${v}`}>
                  <line x1={tx} y1={176} x2={tx} y2={176 + tickSign * tickLen} stroke={fg} strokeWidth={tickStroke} />
                  <text x={tx} y={190} fill={fg} fontSize={tickFont} textAnchor="middle">
                    {v.toFixed(1)}
                  </text>
                  <line x1={44} y1={ty} x2={44 - tickSign * tickLen} y2={ty} stroke={fg} strokeWidth={tickStroke} />
                  <text x={37} y={ty + 3} fill={fg} fontSize={tickFont} textAnchor="end">
                    {v.toFixed(1)}
                  </text>
                </g>
              );
            })}
            <text x={120} y={208} fill={fg} fontSize={axisFont} textAnchor="middle">
              False positive rate
            </text>
            <text x={14} y={102} fill={fg} fontSize={axisFont} textAnchor="middle" transform="rotate(-90 14 102)">
              Sensitivity
            </text>

            {spec.conventions.directLabelingPreferred ? (
              <g fontSize={legendFont}>
                <text x={112} y={56} fill={c0} fontWeight="600">
                  Fusion (0.89)
                </text>
                <text x={112} y={102} fill={c1} fontWeight="600">
                  Baseline (0.74)
                </text>
              </g>
            ) : (
              <g transform="translate(106 132)">
                {spec.conventions.legendFrame && (
                  <rect x={-4} y={-8} width={88} height={32} fill={bg} stroke={fg} strokeWidth={axisStroke} />
                )}
                <line x1={0} y1={2} x2={14} y2={2} stroke={c0} strokeWidth={dataStroke} />
                <text x={18} y={5} fill={fg} fontSize={legendFont}>
                  Fusion
                </text>
                <line x1={0} y1={14} x2={14} y2={14} stroke={c1} strokeWidth={dataStroke} strokeDasharray="4 2" />
                <text x={18} y={17} fill={fg} fontSize={legendFont}>
                  Baseline
                </text>
              </g>
            )}
          </g>

          <g>
            <text
              x={226}
              y={20}
              fill={fg}
              fontSize={panelFont}
              fontWeight={spec.typography.panelLabelWeight}
            >
              {panelGlyph("b", spec.typography.panelLabelCase)}
            </text>
            {renderAxes(258, 28, 166, 148)}
            {[0.6, 0.8, 1.0].map((v) => {
              const frac = (v - 0.55) / 0.45;
              const ty = 176 - frac * 148;
              return (
                <g key={`by-${v}`}>
                  <line x1={258} y1={ty} x2={258 - tickSign * tickLen} y2={ty} stroke={fg} strokeWidth={tickStroke} />
                  <text x={251} y={ty + 3} fill={fg} fontSize={tickFont} textAnchor="end">
                    {v.toFixed(1)}
                  </text>
                </g>
              );
            })}
            {GROUP_POINTS.map((group, idx) => {
              const cx = 290 + idx * 52;
              const col = [c1, c0, c2][idx] ?? c0;
              const yFor = (val: number) => 176 - ((val - 0.55) / 0.45) * 148;
              const yMean = yFor(group.mean);
              const yHi = yFor(group.mean + group.err);
              const yLo = yFor(group.mean - group.err);
              return (
                <g key={group.label}>
                  <rect
                    x={cx - 14}
                    y={yMean}
                    width={28}
                    height={176 - yMean}
                    fill={col}
                    opacity={spec.conventions.showIndividualPoints ? 0.22 : 0.72}
                    stroke={col}
                    strokeWidth={axisStroke}
                  />
                  <line x1={cx} y1={yHi} x2={cx} y2={yLo} stroke={fg} strokeWidth={dataStroke} />
                  <line x1={cx - 4} y1={yHi} x2={cx + 4} y2={yHi} stroke={fg} strokeWidth={dataStroke} />
                  <line x1={cx - 4} y1={yLo} x2={cx + 4} y2={yLo} stroke={fg} strokeWidth={dataStroke} />
                  {spec.conventions.showIndividualPoints &&
                    group.pts.map((pt, pIdx) => {
                      const jitter = ((pIdx % 3) - 1) * 5.5;
                      return (
                        <circle
                          key={`${group.label}-${pIdx}`}
                          cx={cx + jitter}
                          cy={yFor(pt)}
                          r={2.3}
                          fill={col}
                          stroke={bg}
                          strokeWidth={0.5}
                        />
                      );
                    })}
                  <line x1={cx} y1={176} x2={cx} y2={176 + tickSign * tickLen} stroke={fg} strokeWidth={tickStroke} />
                  <text x={cx} y={190} fill={fg} fontSize={tickFont} textAnchor="middle">
                    {group.label}
                  </text>
                </g>
              );
            })}
            <text x={341} y={208} fill={fg} fontSize={axisFont} textAnchor="middle">
              Model arm (n = 6 seeds)
            </text>
            <text x={228} y={102} fill={fg} fontSize={axisFont} textAnchor="middle" transform="rotate(-90 228 102)">
              AUROC
            </text>
          </g>

          <g>
            <text
              x={452}
              y={20}
              fill={fg}
              fontSize={panelFont}
              fontWeight={spec.typography.panelLabelWeight}
            >
              {panelGlyph("c", spec.typography.panelLabelCase)}
            </text>
            {HEATMAP_VALUES.map((row, r) =>
              row.map((val, c) => (
                <rect
                  key={`cell-${r}-${c}`}
                  x={480 + c * 32}
                  y={36 + r * 32}
                  width={31}
                  height={31}
                  fill={interpolateRamp(ramp, val)}
                />
              )),
            )}
            <rect x={480} y={36} width={127} height={127} fill="none" stroke={fg} strokeWidth={axisStroke} />
            {["N", "S", "G", "P"].map((lbl, idx) => (
              <g key={`hm-${lbl}`}>
                <text x={496 + idx * 32} y={178} fill={fg} fontSize={tickFont} textAnchor="middle">
                  {lbl}
                </text>
                <text x={473} y={55 + idx * 32} fill={fg} fontSize={tickFont} textAnchor="end">
                  {lbl}
                </text>
              </g>
            ))}
            <text x={544} y={208} fill={fg} fontSize={axisFont} textAnchor="middle">
              Predicted class
            </text>
            {Array.from({ length: 16 }, (_, idx) => {
              const frac = 1 - idx / 15;
              return (
                <rect
                  key={`cb-${idx}`}
                  x={618}
                  y={36 + idx * 7.95}
                  width={10}
                  height={8.2}
                  fill={interpolateRamp(ramp, frac)}
                />
              );
            })}
            <rect x={618} y={36} width={10} height={127} fill="none" stroke={fg} strokeWidth={axisStroke} />
            <text x={632} y={42} fill={fg} fontSize={tickFont}>
              1.0
            </text>
            <text x={632} y={102} fill={fg} fontSize={tickFont}>
              0.5
            </text>
            <text x={632} y={163} fill={fg} fontSize={tickFont}>
              0.0
            </text>
          </g>
        </svg>
      </div>
    </div>
  );
}
