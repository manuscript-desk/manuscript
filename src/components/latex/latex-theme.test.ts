import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { latexPalette, latexSurfaces } from "./latex-theme";

function luminance(hex: string) {
  const channels = hex.slice(1).match(/../g)!.map((value) => parseInt(value, 16) / 255).map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
}

function composite(overlay: string, background: string) {
  const alpha = parseInt(overlay.slice(7), 16) / 255;
  const channels = (hex: string) => hex.slice(1, 7).match(/../g)!.map((value) => parseInt(value, 16));
  const ground = channels(background);
  return "#" + channels(overlay).map((channel, index) => Math.round(channel * alpha + ground[index] * (1 - alpha)).toString(16).padStart(2, "0")).join("");
}

describe("LaTeX syntax contrast", () => {
  it.each(["light", "dark"] as const)("meets WCAG AA for every syntax colour in %s mode", (mode) => {
    const css = readFileSync(new URL("../../app/globals.css", import.meta.url), "utf8");
    const rootBlock = css.match(/\n:root \{([^}]+)\}/)![1];
    const darkBlock = css.match(/\n\.dark,\s*\n?\[data-theme="e2-dark"\]\s*\{([^}]+)\}/)![1];
    const parseVars = (block: string) => {
      const vars = new Map<string, string>();
      for (const match of block.matchAll(/--([a-z0-9-]+):\s*([^;]+);/gi)) {
        vars.set(match[1], match[2].trim());
      }
      return vars;
    };
    const vars = parseVars(rootBlock);
    if (mode === "dark") {
      for (const [k, v] of parseVars(darkBlock)) vars.set(k, v);
    }
    const resolveHex = (name: string, depth = 0): string => {
      if (depth > 8) throw new Error(`Cycle resolving --${name}`);
      const raw = vars.get(name);
      if (!raw) throw new Error(`Missing CSS token --${name}`);
      const ref = raw.match(/^var\(--([a-z0-9-]+)\)$/i);
      if (ref) return resolveHex(ref[1], depth + 1);
      if (/^#[0-9a-f]{6}$/i.test(raw)) return raw;
      throw new Error(`Expected hex for --${name}, got ${raw}`);
    };
    const surface = (name: string) => resolveHex(name);
    const contrast = (ink: string, ground: string) => {
      const values = [luminance(ink), luminance(ground)];
      return (Math.max(...values) + 0.05) / (Math.min(...values) + 0.05);
    };
    const colours = { text: surface("foreground"), ...latexPalette[mode] };
    const active = latexSurfaces[mode].active;
    expect(parseInt(active.slice(7), 16)).toBeLessThan(255);
    const activeBackground = composite(active, surface("background"));
    const activeSelection = composite(active, latexSurfaces[mode].selection);
    expect(activeSelection).not.toBe(activeBackground);
    for (const [name, colour] of Object.entries(colours)) {
      for (const ground of [surface("background"), activeBackground, latexSurfaces[mode].selection, activeSelection]) expect(contrast(colour, ground), `${mode} ${name} on ${ground}`).toBeGreaterThanOrEqual(4.5);
    }
    for (const ground of [surface("background"), activeBackground]) expect(contrast(latexSurfaces[mode].gutter, ground), `${mode} gutter on ${ground}`).toBeGreaterThanOrEqual(4.5);
  });
});
