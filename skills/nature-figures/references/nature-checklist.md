# Nature Figure Audit Checklist

Check every item below before moving a figure into `figures/` or citing it in `thesis/prose/`.

## Geometry and export

- Figure width matches `figures/style.json` (`89 mm` single, `120 mm` one-and-a-half, or `183 mm` double column) and height is at most `170 mm`.
- Saved as vector PDF with `pdf.fonttype = 42` so text stays selectable and editable.
- Any rasterised panel (microscopy, spectrogram, dense scatter or image) is at least `300 DPI`, ideally `450 DPI`.
- Margins use `constrained_layout` or balanced padding with zero clipped axis labels or tick marks.

## Typography and labelling

- Font is sans-serif (`Helvetica` or `Arial` preferred) across every panel and colour bar.
- Axis, tick and annotation text sits within `5--7 pt` at final print size, with no sub-5 pt micro-text and no giant unscaled `12 pt` defaults.
- Multi-panel labels are `8 pt` bold lowercase (`a`, `b`, `c`) aligned cleanly on shared column and row baselines.
- Axis labels carry units in SI form (`Hz`, `ms`, `nm`, `mm`) and spell out non-standard abbreviations in the caption.

## Visual restraint and accessibility

- Top and right spines are hidden on line and summary plots.
- Background is plain white (`#FFFFFF`) with no decorative grid lines, drop shadows or legend frames.
- Categorical hues follow `figures/style.json` (Okabe-Ito default) with no red-green contrasts.
- Continuous scales use `viridis` or `cividis` (never `jet` or `rainbow`) with an explicit colour bar and unit label.
- Panels remain distinguishable when desaturated to greyscale via markers, dashes or direct labels.

## Statistical integrity and privacy

- Summary plots with `n < 30` display individual data points.
- Every error bar or confidence band is defined in the caption (SD, SEM, IQR or 95% CI).
- Exact sample size `n` (samples, runs or seeds) and statistical test with multiple-comparison correction are stated.
- No personal, subject, session or sensitive file identifiers appear anywhere in axis ticks, titles, legends or metadata.
- Every plotted subgroup count meets the workspace's minimum cell size.
