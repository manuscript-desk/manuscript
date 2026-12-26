"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDownIcon, CheckIcon, CircleAlertIcon, CopyIcon, RotateCcwIcon, TriangleAlertIcon } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import {
  checkNatureCompliance,
  DIVERGING_COLORMAPS,
  PALETTE_PRESETS,
  PREFERRED_FORMATS,
  presetStyle,
  renderMplStyle,
  renderPythonHelper,
  SEQUENTIAL_COLORMAPS,
  STYLE_PRESETS,
  type FigureStyleSpec,
  type PresetId,
} from "@/lib/figure-style/schema";
import { NatureSpecimenPreview } from "./nature-preview";

function NumberField({
  id,
  label,
  value,
  step = 1,
  min,
  max,
  unit,
  onChange,
}: {
  id: string;
  label: string;
  value: number;
  step?: number;
  min: number;
  max: number;
  unit?: string;
  onChange: (next: number) => void;
}) {
  const [text, setText] = useState<string | null>(null);
  const committed = Number.isFinite(value) ? String(value) : "";
  const showDraft = text !== null && (text.trim() === "" || Number(text) === value);
  return (
    <label htmlFor={id} className="flex flex-col gap-1.5 text-xs">
      <span className="text-muted-foreground">{label}</span>
      <div className="flex items-center gap-1.5">
        <Input
          id={id}
          type="number"
          step={step}
          min={min}
          max={max}
          value={showDraft ? text : committed}
          onChange={(event) => {
            const next = event.target.value;
            setText(next);
            const parsed = Number(next);
            if (next.trim() !== "" && Number.isFinite(parsed)) onChange(parsed);
          }}
          onBlur={() => setText(null)}
          className="h-8 tabular"
        />
        {unit && <span className="text-xs text-muted-foreground">{unit}</span>}
      </div>
    </label>
  );
}

const parseFontStack = (text: string) =>
  text
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);

function FontStackField({ value, onChange }: { value: string[]; onChange: (next: string[]) => void }) {
  const [text, setText] = useState<string | null>(null);
  const showDraft = text !== null && parseFontStack(text).join("\n") === value.join("\n");
  const emptied = text !== null && parseFontStack(text).length === 0;
  return (
    <label htmlFor="font-stack" className="flex flex-col gap-1.5 text-xs">
      <span className="text-muted-foreground">Sans-serif font stack (comma-separated)</span>
      <Input
        id="font-stack"
        value={showDraft || emptied ? text : value.join(", ")}
        aria-invalid={emptied || undefined}
        onChange={(event) => {
          setText(event.target.value);
          const list = parseFontStack(event.target.value);
          if (list.length > 0) onChange(list);
        }}
        onBlur={() => setText(null)}
      />
      {emptied && <span className="text-muted-foreground">Keeping {value.join(", ")} until you name a font.</span>}
    </label>
  );
}

function OptionSelect<T extends string>({
  label,
  ariaLabel = label,
  value,
  options,
  onChange,
}: {
  label: string;
  ariaLabel?: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (next: T) => void;
}) {
  return (
    <div className="flex flex-col gap-1.5 text-xs">
      <span className="text-muted-foreground">{label}</span>
      <Select
        value={value}
        items={options}
        onValueChange={(next) => {
          if (options.some((option) => option.value === next)) onChange(next as T);
        }}
      >
        <SelectTrigger aria-label={ariaLabel} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {options.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </div>
  );
}

function ToggleRow({
  label,
  detail,
  checked,
  onCheckedChange,
}: {
  label: string;
  detail: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4 py-2.5">
      <div className="min-w-0">
        <p className="text-sm font-medium">{label}</p>
        <p className="text-xs text-muted-foreground">{detail}</p>
      </div>
      <Switch aria-label={label} checked={checked} onCheckedChange={onCheckedChange} />
    </div>
  );
}

export function FigureStyleEditor({
  initial,
  initialSeeded,
  initialRevision = null,
  initialError = null,
}: {
  initial: FigureStyleSpec;
  initialSeeded: boolean;
  initialRevision?: string | null;
  initialError?: string | null;
}) {
  const [saved, setSaved] = useState<FigureStyleSpec>(initial);
  const [draft, setDraft] = useState<FigureStyleSpec>(initial);
  const [seeded, setSeeded] = useState(initialSeeded);
  const [revision, setRevision] = useState<string | null>(initialRevision);
  const [errorMessage, setErrorMessage] = useState<string | null>(initialError);
  const [conflictCurrent, setConflictCurrent] = useState<{ spec: FigureStyleSpec; revision: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [grayscale, setGrayscale] = useState(false);
  const [column, setColumn] = useState<"single" | "one-half" | "double">("double");
  const [copiedTab, setCopiedTab] = useState<string | null>(null);
  const specimenPanelRef = useRef<HTMLDivElement>(null);
  const specimenHeadingRef = useRef<HTMLHeadingElement>(null);

  const columnWidthMm = {
    single: draft.dimensions.singleColumnMm,
    "one-half": draft.dimensions.oneAndHalfColumnMm,
    double: draft.dimensions.doubleColumnMm,
  }[column];
  const widestMm = Math.max(draft.dimensions.singleColumnMm, draft.dimensions.oneAndHalfColumnMm, draft.dimensions.doubleColumnMm);
  const specimenRatio = Math.min(1, Math.max(0.2, columnWidthMm / widestMm));

  const dirty = useMemo(() => JSON.stringify(draft) !== JSON.stringify(saved), [draft, saved]);
  const checks = useMemo(() => checkNatureCompliance(draft), [draft]);
  const passingChecks = useMemo(() => checks.filter((c) => c.severity === "pass").length, [checks]);
  const statusLabel = dirty
    ? "Unsaved changes"
    : seeded
      ? "Nature Portfolio defaults"
      : (STYLE_PRESETS[draft.preset as PresetId]?.name ?? "Custom style");

  const jumpToSpecimen = () => {
    const target = specimenPanelRef.current ?? specimenHeadingRef.current;
    const reduced =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const behavior: ScrollBehavior = reduced ? "auto" : "smooth";
    const scroller = target?.closest<HTMLElement>('[data-slot="figure-style-scroll"]');
    if (target && scroller && typeof scroller.scrollTo === "function") {
      const header = scroller.querySelector<HTMLElement>('[data-slot="figure-style-header"]');
      const headerHeight = header ? header.getBoundingClientRect().height : 0;
      const top = Math.max(
        0,
        scroller.scrollTop + target.getBoundingClientRect().top - scroller.getBoundingClientRect().top - headerHeight - 16,
      );
      scroller.scrollTo({ top, behavior });
    } else {
      target?.scrollIntoView?.({ behavior, block: "start" });
    }
    specimenHeadingRef.current?.focus({ preventScroll: true });
  };
  const mplstyleResult = useMemo(() => {
    try {
      return { text: renderMplStyle(draft), error: null as string | null };
    } catch (error) {
      return {
        text: "",
        error: `Invalid figure style: ${error instanceof Error ? error.message : "cannot render stylesheet."}`,
      };
    }
  }, [draft]);
  const pythonHelper = useMemo(() => renderPythonHelper(draft), [draft]);
  const jsonText = useMemo(() => `${JSON.stringify(draft, null, 2)}\n`, [draft]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const update = (mutator: (prev: FigureStyleSpec) => FigureStyleSpec) => {
    setDraft((prev) => mutator(prev));
  };

  const applyPreset = (id: PresetId) => {
    setDraft(presetStyle(id));
  };

  const save = async (overrideBase?: string) => {
    setSaving(true);
    try {
      const baseToSend = overrideBase ?? revision;
      const response = await fetch("/api/figure-style", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          spec: draft,
          ...(baseToSend ? { base: baseToSend } : {}),
        }),
      });
      const body = (await response.json()) as {
        spec?: FigureStyleSpec;
        revision?: string;
        error?: string;
        conflict?: boolean;
        current?: { spec: FigureStyleSpec; revision: string };
      };
      if (!response.ok || !body.spec) {
        const message = body.error ?? "Could not save the figure style.";
        setErrorMessage(message);
        if (response.status === 409 && body.conflict && body.current) {
          setConflictCurrent(body.current);
        }
        toast.error(message);
        return;
      }
      setSaved(body.spec);
      setDraft(body.spec);
      setRevision(body.revision ?? null);
      setSeeded(false);
      setErrorMessage(null);
      setConflictCurrent(null);
      toast.success("Saved figures/style.json and figures/style.mplstyle.");
    } catch {
      const message = "Could not reach the Manuscript server.";
      setErrorMessage(message);
      toast.error(message);
    } finally {
      setSaving(false);
    }
  };

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedTab(key);
      setTimeout(() => setCopiedTab((current) => (current === key ? null : current)), 1500);
    } catch {
      toast.error("Could not copy to clipboard.");
    }
  };

  return (
    <div className="pb-24">
      <header
        data-slot="figure-style-header"
        className="sticky top-0 z-10 border-b bg-background/95 backdrop-blur-xs"
      >
        <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-3 px-6 py-3">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5">
            <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">Figure Style</h1>
            <span className="text-xs text-muted-foreground">{statusLabel}</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" size="sm" className="lg:hidden" onClick={jumpToSpecimen}>
              <ArrowDownIcon data-icon="inline-start" />
              Jump to specimen
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={!dirty || saving}
              onClick={() => setDraft(saved)}
            >
              <RotateCcwIcon />
              Revert
            </Button>
            <Button size="sm" className="min-w-32" disabled={saving || (!dirty && !seeded)} onClick={() => void save()}>
              {saving ? "Saving…" : seeded && !dirty ? "Save Nature seed" : "Save style"}
            </Button>
          </div>
        </div>
      </header>

      <div className="mx-auto w-full max-w-6xl px-6 pt-6">
        <p className="max-w-[68ch] text-sm text-muted-foreground">
          Define one consistent visual standard for every figure your experiment agents generate.
          Saved settings write <code className="font-mono text-xs">figures/style.json</code> and{" "}
          <code className="font-mono text-xs">figures/style.mplstyle</code> and expose{" "}
          <code className="font-mono text-xs">manuscript://figures/style</code> over MCP.
        </p>

      {errorMessage && (
        <div
          role="alert"
          className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-md border border-destructive/40 bg-destructive/10 px-3.5 py-2.5 text-xs text-foreground"
        >
          <span className="flex items-start gap-2">
            <CircleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-destructive" />
            <span>
              {errorMessage}
              {revision === null && !conflictCurrent && (
                <> Saving now will overwrite figures/style.json on disk without a conflict check.</>
              )}
            </span>
          </span>
          {conflictCurrent && (
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="xs"
                onClick={() => {
                  setSaved(conflictCurrent.spec);
                  setDraft(conflictCurrent.spec);
                  setRevision(conflictCurrent.revision);
                  setSeeded(false);
                  setConflictCurrent(null);
                  setErrorMessage(null);
                }}
              >
                Load disk version
              </Button>
              <Button
                variant="destructive"
                size="xs"
                disabled={saving}
                onClick={() => void save(conflictCurrent.revision)}
              >
                Overwrite disk version
              </Button>
            </div>
          )}
        </div>
      )}

      <section aria-label="Style presets" className="border-b py-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-medium">Publication preset</h2>
            <p className="text-xs text-muted-foreground">
              Start from a journal or thesis specification, then tune any parameter below.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {(Object.keys(STYLE_PRESETS) as PresetId[]).map((id) => {
              const preset = STYLE_PRESETS[id];
              const active = draft.preset === id;
              return (
                <Button
                  key={id}
                  variant={active ? "secondary" : "outline"}
                  size="sm"
                  aria-pressed={active}
                  onClick={() => applyPreset(id)}
                >
                  {preset.name}
                </Button>
              );
            })}
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-10 pt-8 lg:grid-cols-12 lg:items-start">
        <div className="space-y-8 lg:col-span-6">
          <section aria-label="Dimensions" className="space-y-3 border-b pb-6">
            <div>
              <h2 className="text-sm font-semibold">Dimensions (mm)</h2>
              <p className="text-xs text-muted-foreground">
                Nature column widths are 89 mm single, 120–136 mm one-and-a-half, 183 mm double, and 170 mm maximum height.
              </p>
            </div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <NumberField
                id="single-col-mm"
                label="Single column"
                value={draft.dimensions.singleColumnMm}
                min={40}
                max={160}
                unit="mm"
                onChange={(v) =>
                  update((p) => ({ ...p, preset: "custom", dimensions: { ...p.dimensions, singleColumnMm: v } }))
                }
              />
              <NumberField
                id="one-half-col-mm"
                label="1.5 column"
                value={draft.dimensions.oneAndHalfColumnMm}
                min={80}
                max={200}
                unit="mm"
                onChange={(v) =>
                  update((p) => ({ ...p, preset: "custom", dimensions: { ...p.dimensions, oneAndHalfColumnMm: v } }))
                }
              />
              <NumberField
                id="double-col-mm"
                label="Double column"
                value={draft.dimensions.doubleColumnMm}
                min={110}
                max={240}
                unit="mm"
                onChange={(v) =>
                  update((p) => ({ ...p, preset: "custom", dimensions: { ...p.dimensions, doubleColumnMm: v } }))
                }
              />
              <NumberField
                id="max-height-mm"
                label="Max height"
                value={draft.dimensions.maxHeightMm}
                min={60}
                max={260}
                unit="mm"
                onChange={(v) =>
                  update((p) => ({ ...p, preset: "custom", dimensions: { ...p.dimensions, maxHeightMm: v } }))
                }
              />
              <NumberField
                id="aspect-ratio"
                label="Default aspect"
                value={draft.dimensions.defaultAspectRatio}
                step={0.02}
                min={0.25}
                max={2}
                onChange={(v) =>
                  update((p) => ({ ...p, preset: "custom", dimensions: { ...p.dimensions, defaultAspectRatio: v } }))
                }
              />
            </div>
          </section>

          <section aria-label="Typography" className="space-y-3 border-b pb-6">
            <div>
              <h2 className="text-sm font-semibold">Typography</h2>
              <p className="text-xs text-muted-foreground">
                Nature requires sans-serif text (Helvetica or Arial) at 5–7 pt final size and 8 pt bold lowercase panel labels.
              </p>
            </div>
            <FontStackField
              value={draft.typography.fontFamily}
              onChange={(list) =>
                update((p) => ({ ...p, preset: "custom", typography: { ...p.typography, fontFamily: list } }))
              }
            />
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <NumberField
                id="axis-label-pt"
                label="Axis labels"
                value={draft.typography.axisLabelPt}
                step={0.5}
                min={4}
                max={14}
                unit="pt"
                onChange={(v) =>
                  update((p) => ({ ...p, preset: "custom", typography: { ...p.typography, axisLabelPt: v } }))
                }
              />
              <NumberField
                id="tick-label-pt"
                label="Tick labels"
                value={draft.typography.tickLabelPt}
                step={0.5}
                min={4}
                max={12}
                unit="pt"
                onChange={(v) =>
                  update((p) => ({ ...p, preset: "custom", typography: { ...p.typography, tickLabelPt: v } }))
                }
              />
              <NumberField
                id="legend-pt"
                label="Legend"
                value={draft.typography.legendPt}
                step={0.5}
                min={4}
                max={12}
                unit="pt"
                onChange={(v) =>
                  update((p) => ({ ...p, preset: "custom", typography: { ...p.typography, legendPt: v } }))
                }
              />
              <NumberField
                id="panel-label-pt"
                label="Panel labels"
                value={draft.typography.panelLabelPt}
                step={0.5}
                min={6}
                max={14}
                unit="pt"
                onChange={(v) =>
                  update((p) => ({ ...p, preset: "custom", typography: { ...p.typography, panelLabelPt: v } }))
                }
              />
              <OptionSelect
                label="Panel case"
                ariaLabel="Panel label case"
                value={draft.typography.panelLabelCase}
                options={[
                  { value: "lowercase", label: "a, b, c (Nature)" },
                  { value: "uppercase", label: "A, B, C" },
                ]}
                onChange={(value) => update((p) => ({ ...p, preset: "custom", typography: { ...p.typography, panelLabelCase: value } }))}
              />
              <OptionSelect
                label="Panel weight"
                ariaLabel="Panel label weight"
                value={draft.typography.panelLabelWeight}
                options={[
                  { value: "bold", label: "Bold" },
                  { value: "normal", label: "Regular" },
                ]}
                onChange={(value) => update((p) => ({ ...p, preset: "custom", typography: { ...p.typography, panelLabelWeight: value } }))}
              />
            </div>
            <ToggleRow
              label="Embed editable TrueType 42 fonts"
              detail="Sets pdf.fonttype = 42 and svg.fonttype = none so Nature production editors can edit labels."
              checked={draft.typography.embedFonts}
              onCheckedChange={(checked) =>
                update((p) => ({ ...p, preset: "custom", typography: { ...p.typography, embedFonts: checked } }))
              }
            />
          </section>

          <section aria-label="Axes and strokes" className="space-y-3 border-b pb-6">
            <div>
              <h2 className="text-sm font-semibold">Axes, spines and strokes</h2>
              <p className="text-xs text-muted-foreground">
                Keep axis weights in 0.25–1.0 pt, remove top and right spines, and avoid background grid clutter.
              </p>
            </div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <NumberField
                id="axis-line-pt"
                label="Axis line"
                value={draft.strokes.axisLinePt}
                step={0.05}
                min={0.2}
                max={2.5}
                unit="pt"
                onChange={(v) =>
                  update((p) => ({ ...p, preset: "custom", strokes: { ...p.strokes, axisLinePt: v } }))
                }
              />
              <NumberField
                id="data-line-pt"
                label="Data line"
                value={draft.strokes.dataLinePt}
                step={0.1}
                min={0.4}
                max={3.5}
                unit="pt"
                onChange={(v) =>
                  update((p) => ({ ...p, preset: "custom", strokes: { ...p.strokes, dataLinePt: v } }))
                }
              />
              <NumberField
                id="tick-length-pt"
                label="Tick length"
                value={draft.strokes.tickLengthPt}
                step={0.5}
                min={1}
                max={8}
                unit="pt"
                onChange={(v) =>
                  update((p) => ({ ...p, preset: "custom", strokes: { ...p.strokes, tickLengthPt: v } }))
                }
              />
              <OptionSelect
                label="Tick direction"
                value={draft.strokes.tickDirection}
                options={[
                  { value: "out", label: "Outward" },
                  { value: "in", label: "Inward" },
                ]}
                onChange={(value) => update((p) => ({ ...p, preset: "custom", strokes: { ...p.strokes, tickDirection: value } }))}
              />
              <OptionSelect
                label="Grid lines"
                value={draft.strokes.grid}
                options={[
                  { value: "none", label: "None (Nature)" },
                  { value: "y", label: "Horizontal only" },
                  { value: "xy", label: "Both axes" },
                ]}
                onChange={(value) => update((p) => ({ ...p, preset: "custom", strokes: { ...p.strokes, grid: value } }))}
              />
            </div>
            <div className="flex flex-wrap gap-2 pt-1">
              {(["top", "right", "bottom", "left"] as const).map((side) => {
                const active = draft.strokes.spines[side];
                return (
                  <Button
                    key={side}
                    variant={active ? "secondary" : "outline"}
                    size="xs"
                    aria-pressed={active}
                    onClick={() =>
                      update((p) => ({
                        ...p,
                        preset: "custom",
                        strokes: { ...p.strokes, spines: { ...p.strokes.spines, [side]: !active } },
                      }))
                    }
                  >
                    {side[0].toUpperCase() + side.slice(1)} spine: {active ? "on" : "off"}
                  </Button>
                );
              })}
            </div>
          </section>

          <section aria-label="Colour palette" className="space-y-4 border-b pb-6">
            <div>
              <h2 className="text-sm font-semibold">Colour palette</h2>
              <p className="text-xs text-muted-foreground">
                Avoid red-green encodings and rainbow/jet colormaps. Okabe-Ito with Viridis or Cividis stays readable for colour-blind readers and in greyscale.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {PALETTE_PRESETS.map((pal) => (
                <Button
                  key={pal.id}
                  variant={draft.palette.name === pal.name ? "secondary" : "outline"}
                  size="xs"
                  onClick={() =>
                    update((p) => ({
                      ...p,
                      preset: "custom",
                      palette: {
                        ...p.palette,
                        name: pal.name,
                        colorblindSafe: pal.colorblindSafe,
                        grayscaleSafe: pal.grayscaleSafe,
                        categorical: [...pal.colors],
                      },
                    }))
                  }
                >
                  {pal.name}
                </Button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {draft.palette.categorical.map((hex, index) => (
                <label
                  key={index}
                  className="flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs"
                >
                  <input
                    type="color"
                    aria-label={`Series colour ${index + 1}`}
                    value={hex}
                    onChange={(event) => {
                      const next = [...draft.palette.categorical];
                      next[index] = event.target.value.toUpperCase();
                      update((p) => ({
                        ...p,
                        preset: "custom",
                        palette: { ...p.palette, name: "Custom", categorical: next },
                      }));
                    }}
                    className="size-4 cursor-pointer rounded border-0 bg-transparent p-0"
                  />
                  <span className="font-mono text-[11px]">{hex}</span>
                </label>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <OptionSelect
                label="Sequential colormap"
                value={draft.palette.sequential}
                options={SEQUENTIAL_COLORMAPS.map((cm) => ({ value: cm, label: cm }))}
                onChange={(value) => update((p) => ({ ...p, preset: "custom", palette: { ...p.palette, sequential: value } }))}
              />
              <OptionSelect
                label="Diverging colormap"
                value={draft.palette.diverging}
                options={DIVERGING_COLORMAPS.map((cm) => ({ value: cm, label: cm }))}
                onChange={(value) => update((p) => ({ ...p, preset: "custom", palette: { ...p.palette, diverging: value } }))}
              />
            </div>
          </section>

          <section aria-label="Export and scientific conventions" className="space-y-3">
            <h2 className="text-sm font-semibold">Export and scientific conventions</h2>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <OptionSelect
                label="Preferred format"
                value={draft.export.preferredFormat}
                options={PREFERRED_FORMATS.map((fmt) => ({ value: fmt, label: fmt.toUpperCase() }))}
                onChange={(value) => update((p) => ({ ...p, preset: "custom", export: { ...p.export, preferredFormat: value } }))}
              />
              <NumberField
                id="raster-dpi"
                label="Raster DPI"
                value={draft.export.rasterDpi}
                step={50}
                min={150}
                max={1200}
                onChange={(v) =>
                  update((p) => ({ ...p, preset: "custom", export: { ...p.export, rasterDpi: Math.round(v) } }))
                }
              />
              <NumberField
                id="line-art-dpi"
                label="Line art DPI"
                value={draft.export.lineArtDpi}
                step={100}
                min={300}
                max={1200}
                onChange={(v) =>
                  update((p) => ({ ...p, preset: "custom", export: { ...p.export, lineArtDpi: Math.round(v) } }))
                }
              />
            </div>
            <div className="divide-y border-y">
              <ToggleRow
                label="Show individual data points"
                detail="Overlay raw observations over summary bars or boxes whenever n < 30."
                checked={draft.conventions.showIndividualPoints}
                onCheckedChange={(checked) =>
                  update((p) => ({ ...p, preset: "custom", conventions: { ...p.conventions, showIndividualPoints: checked } }))
                }
              />
              <ToggleRow
                label="Prefer direct curve labels"
                detail="Label traces directly where space allows instead of a detached legend box."
                checked={draft.conventions.directLabelingPreferred}
                onCheckedChange={(checked) =>
                  update((p) => ({
                    ...p,
                    preset: "custom",
                    conventions: { ...p.conventions, directLabelingPreferred: checked },
                  }))
                }
              />
              <ToggleRow
                label="Legend border frame"
                detail="Keep off for Nature's minimal presentation."
                checked={draft.conventions.legendFrame}
                onCheckedChange={(checked) =>
                  update((p) => ({ ...p, preset: "custom", conventions: { ...p.conventions, legendFrame: checked } }))
                }
              />
              <ToggleRow
                label="Forbid dual y-axes"
                detail="Split mismatched units into stacked or paired panels instead of overlapping scales."
                checked={draft.conventions.avoidDualAxes}
                onCheckedChange={(checked) =>
                  update((p) => ({ ...p, preset: "custom", conventions: { ...p.conventions, avoidDualAxes: checked } }))
                }
              />
            </div>
            <label htmlFor="custom-notes" className="flex flex-col gap-1.5 pt-2 text-xs">
              <span className="text-muted-foreground">Author instructions sent to experiment agents</span>
              <Textarea
                id="custom-notes"
                rows={4}
                value={draft.conventions.customNotes}
                onChange={(event) =>
                  update((p) => ({ ...p, preset: "custom", conventions: { ...p.conventions, customNotes: event.target.value } }))
                }
              />
            </label>
          </section>
        </div>

        <div className="lg:col-span-6 lg:sticky lg:top-20">
          <div
            ref={specimenPanelRef}
            id="specimen-preview"
            data-slot="specimen-panel"
            className="scroll-mt-20 space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2
                ref={specimenHeadingRef}
                tabIndex={-1}
                className="text-sm font-semibold outline-none focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
              >
                Specimen preview
              </h2>
              <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                {passingChecks === checks.length ? (
                  <CheckIcon aria-hidden className="size-3.5 shrink-0 text-[var(--chart-2)]" />
                ) : (
                  <TriangleAlertIcon aria-hidden className="size-3.5 shrink-0 text-[var(--chart-3)]" />
                )}
                <span className="tabular">
                  {passingChecks} of {checks.length} Nature checks passing
                </span>
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-1.5">
                {(
                  [
                    ["single", `${draft.dimensions.singleColumnMm} mm`],
                    ["one-half", `${draft.dimensions.oneAndHalfColumnMm} mm`],
                    ["double", `${draft.dimensions.doubleColumnMm} mm`],
                  ] as const
                ).map(([key, label]) => (
                  <Button
                    key={key}
                    size="xs"
                    variant={column === key ? "secondary" : "outline"}
                    onClick={() => setColumn(key)}
                  >
                    {label}
                  </Button>
                ))}
              </div>
              <label className="flex items-center gap-2 text-xs text-muted-foreground">
                <span>Greyscale proof</span>
                <Switch aria-label="Greyscale proof" size="sm" checked={grayscale} onCheckedChange={setGrayscale} />
              </label>
            </div>

            <div data-specimen-frame="" className="mx-auto w-full" style={{ maxWidth: `${specimenRatio * 100}%` }}>
              <NatureSpecimenPreview spec={draft} grayscale={grayscale} column={column} />
            </div>
          </div>
        </div>
      </div>

      <div className="mt-10 grid grid-cols-1 gap-8 border-t pt-8 lg:grid-cols-12">
        <section aria-label="Nature guidelines check" className="lg:col-span-5">
          <h2 className="text-xs font-medium text-muted-foreground">Nature Portfolio guidelines check</h2>
          <ul className="mt-2 divide-y border-y">
            {checks.map((check) => (
              <li key={check.id} className="flex items-start gap-2.5 py-2 text-xs">
                {check.severity === "pass" ? (
                  <CheckIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-[var(--chart-2)]" />
                ) : (
                  <TriangleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-[var(--chart-3)]" />
                )}
                <div className="min-w-0">
                  <p className="font-medium">{check.label}</p>
                  <p className="text-muted-foreground">{check.detail}</p>
                </div>
              </li>
            ))}
          </ul>
        </section>

        <section aria-label="Generated artefacts" className="lg:col-span-7">
          <Tabs defaultValue="mplstyle" className="gap-2">
            <div className="flex items-center justify-between gap-2">
              <TabsList variant="line" aria-label="Export format">
                <TabsTrigger value="mplstyle">style.mplstyle</TabsTrigger>
                <TabsTrigger value="python">Python helper</TabsTrigger>
                <TabsTrigger value="json">style.json</TabsTrigger>
              </TabsList>
            </div>
            {(
              [
                ["mplstyle", mplstyleResult.text, mplstyleResult.error],
                ["python", pythonHelper, null],
                ["json", jsonText, null],
              ] as const
            ).map(([key, content, error]) => (
              <TabsContent key={key} value={key} className="space-y-2">
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span className="font-mono">
                    {key === "mplstyle"
                      ? "figures/style.mplstyle"
                      : key === "json"
                        ? "figures/style.json · manuscript://figures/style"
                        : "matplotlib helper"}
                  </span>
                  <Button variant="ghost" size="xs" className="min-w-18" disabled={error !== null} onClick={() => copyText(key, content)}>
                    {copiedTab === key ? <CheckIcon /> : <CopyIcon />}
                    {copiedTab === key ? "Copied" : "Copy"}
                  </Button>
                </div>
                {error ? (
                  <p
                    role="alert"
                    className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs leading-relaxed text-foreground"
                  >
                    <CircleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-destructive" />
                    <span className="min-w-0 break-words">{error}</span>
                  </p>
                ) : (
                  <pre className="max-h-64 overflow-auto rounded-lg border bg-muted/40 p-3 font-mono text-xs leading-relaxed">
                    {content}
                  </pre>
                )}
              </TabsContent>
            ))}
          </Tabs>
        </section>
      </div>
      </div>
    </div>
  );
}
