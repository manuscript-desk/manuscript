import { expect, it } from "vitest";
import { besideDesk, deskPlace, RESEARCH_WINDOW, type DeskPlace } from "./window-place";

const screen = { left: 0, top: 25, width: 2560, height: 1390 };
const place = (window: DeskPlace["window"], on = screen) => besideDesk({ window, screen: on });

it("puts the research window on the right of the desk, at the desk's height, when the screen has room there", () => {
  expect(place({ left: 100, top: 60, width: 1400, height: 900 })).toEqual({ side: "right", bounds: { left: 1500, top: 60, width: RESEARCH_WINDOW.width, height: 900 } });
  expect(place({ left: 1500, top: 60, width: 500, height: 900 })).toEqual({ side: "right", bounds: { left: 2000, top: 60, width: 560, height: 900 } });
});

it("puts it on the left of the desk when only the left has room", () => {
  expect(place({ left: 1100, top: 25, width: 1460, height: 1390 })).toEqual({ side: "left", bounds: { left: 380, top: 25, width: RESEARCH_WINDOW.width, height: 1390 } });
  expect(place({ left: 560, top: 25, width: 2000, height: 1390 })).toEqual({ side: "left", bounds: { left: 0, top: 25, width: 560, height: 1390 } });
});

it("covers the left of the desk, where the editor is, on a screen with no room beside the desk", () => {
  const laptop = { left: 0, top: 33, width: 1470, height: 923 };
  expect(place({ left: 0, top: 33, width: 1470, height: 923 }, laptop)).toEqual({ side: "left", bounds: { left: 0, top: 33, width: RESEARCH_WINDOW.width, height: 923 } });
  expect(place({ left: 200, top: 100, width: 1100, height: 700 }, laptop)).toEqual({ side: "left", bounds: { left: 0, top: 100, width: RESEARCH_WINDOW.width, height: 700 } });
  expect(place({ left: 0, top: 0, width: 400, height: 300 }, { left: 0, top: 0, width: 400, height: 300 })).toEqual({ side: "left", bounds: { left: 0, top: 0, width: 400, height: 300 } });
});

it("keeps the window at least the minimum height and inside the screen, also for a desk that reaches past the screen", () => {
  expect(place({ left: 100, top: 1200, width: 1000, height: 300 })).toEqual({ side: "right", bounds: { left: 1100, top: 1415 - RESEARCH_WINDOW.minHeight, width: RESEARCH_WINDOW.width, height: RESEARCH_WINDOW.minHeight } });
  expect(place({ left: -300, top: -50, width: 1300, height: 2000 })).toEqual({ side: "right", bounds: { left: 1000, top: 25, width: RESEARCH_WINDOW.width, height: 1390 } });
  expect(place({ left: 5000, top: 25, width: 900, height: 900 })).toEqual({ side: "left", bounds: { left: 2560 - RESEARCH_WINDOW.width, top: 25, width: RESEARCH_WINDOW.width, height: 900 } });
  const second = { left: -1920, top: -1080, width: 1920, height: 1055 };
  expect(place({ left: -1900, top: -1000, width: 900, height: 800 }, second)).toEqual({ side: "right", bounds: { left: -1000, top: -1000, width: RESEARCH_WINDOW.width, height: 800 } });
});

it("takes only whole screen points in a bounded range, with no other field", () => {
  const good = { window: { left: -10, top: 0, width: 1200, height: 800 }, screen };
  expect(deskPlace.parse(good)).toEqual(good);
  for (const bad of [
    { ...good, window: { ...good.window, left: 10.5 } },
    { ...good, window: { ...good.window, width: 0 } },
    { ...good, window: { ...good.window, height: -1 } },
    { ...good, window: { ...good.window, left: 40_000 } },
    { ...good, screen: { ...screen, width: Number.NaN } },
    { ...good, screen: { ...screen, width: 40_000 } },
    { ...good, screen: { ...screen, state: "fullscreen" } },
    { ...good, windowId: 7 },
    { window: good.window },
    { ...good, window: { left: "0", top: 0, width: 1200, height: 800 } },
  ]) expect(deskPlace.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
});
