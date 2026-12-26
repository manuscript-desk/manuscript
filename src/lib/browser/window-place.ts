import { z } from "zod";

// Chrome 158 keeps a window at least 500 by 375 points (measured), so the window goes beside the desk only where 500 points fit.
export const RESEARCH_WINDOW = { width: 720, minWidth: 500, minHeight: 600 } as const;

const coordinate = z.number().int().min(-32_768).max(32_768);
const extent = z.number().int().min(1).max(32_768);
export const windowRect = z.object({ left: coordinate, top: coordinate, width: extent, height: extent }).strict();
export type WindowRect = z.infer<typeof windowRect>;
// What the desk sends with Show window: its own window and the free area of its screen, in screen points from the top left of the main display.
export const deskPlace = z.object({ window: windowRect, screen: windowRect }).strict();
export type DeskPlace = z.infer<typeof deskPlace>;
export type WindowSide = "right" | "left";

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);

export function besideDesk({ window: desk, screen }: DeskPlace): { side: WindowSide; bounds: WindowRect } {
  const right = screen.left + screen.width, bottom = screen.top + screen.height;
  const deskLeft = clamp(desk.left, screen.left, right), deskRight = clamp(desk.left + desk.width, screen.left, right);
  const deskTop = clamp(desk.top, screen.top, bottom), deskBottom = clamp(desk.top + desk.height, screen.top, bottom);
  const height = Math.min(screen.height, Math.max(deskBottom - deskTop, RESEARCH_WINDOW.minHeight));
  const top = clamp(deskTop, screen.top, bottom - height);
  const roomRight = right - deskRight, roomLeft = deskLeft - screen.left;
  if (roomRight >= RESEARCH_WINDOW.minWidth) return { side: "right", bounds: { left: deskRight, top, width: Math.min(RESEARCH_WINDOW.width, roomRight), height } };
  if (roomLeft >= RESEARCH_WINDOW.minWidth) {
    const width = Math.min(RESEARCH_WINDOW.width, roomLeft);
    return { side: "left", bounds: { left: deskLeft - width, top, width, height } };
  }
  // With no room beside the desk, the window covers the desk's left side, where the editor is, so the agent panel and its hand-over line stay in view.
  return { side: "left", bounds: { left: screen.left, top, width: Math.min(RESEARCH_WINDOW.width, screen.width), height } };
}
