// @vitest-environment jsdom
import "@/test/dom";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RedlineStrip, type RedlineData } from "./redline-strip";

const refreshMock = vi.hoisted(() => vi.fn());

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: refreshMock }),
}));

const SAMPLE_REDLINE: RedlineData = {
  snapshotId: "snap-1",
  snapshotLabel: "Baseline draft",
  file: {
    path: "draft/02-methods-perovskite-thermal-cycling-encapsulation-protocol.tex",
    status: "modified",
    binary: false,
    drift: false,
    hunks: [
      {
        id: "h-1",
        header: "@@ -12,3 +12,3 @@",
        oldStart: 12,
        oldLines: 3,
        newStart: 12,
        newLines: 3,
        decision: "pending",
        lines: [
          { type: "context", text: "Encapsulated films were aged under nitrogen." },
          { type: "del", text: "Annealing lasted 10 min at 90 C." },
          { type: "add", text: "Annealing lasted 15 min at 100 C under dry nitrogen." },
        ],
      },
    ],
  },
};

afterEach(() => {
  refreshMock.mockReset();
  vi.unstubAllGlobals();
});

describe("RedlineStrip", () => {
  it("renders colorblind-safe diff markers, W1 mono del, W4 wrapped path, and semantic prose redlines", () => {
    render(<RedlineStrip redline={SAMPLE_REDLINE} />);

    expect(screen.getByText("Redline changes")).toBeTruthy();
    const pathEl = screen.getByText(SAMPLE_REDLINE.file.path);
    expect(pathEl.className).toContain("e2-path");

    expect(screen.getByText("−1")).toBeTruthy();
    expect(screen.getByText("+1")).toBeTruthy();

    const dels = document.querySelectorAll("del");
    const ins = document.querySelectorAll("ins");
    expect(dels.length).toBe(2);
    expect(ins.length).toBe(2);
    expect(dels[0]?.className).toContain("e2-del");
    expect(dels[1]?.className).toContain("e2-del-mono");
  });

  it("saves a copy on Keep and restores the file on Undo", async () => {
    const fetchMock = vi.fn(async () => Response.json({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);

    const { unmount } = render(<RedlineStrip redline={SAMPLE_REDLINE} />);
    fireEvent.click(screen.getByRole("button", { name: "Keep" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/history",
        expect.objectContaining({ method: "POST" }),
      );
    });
    expect(refreshMock).toHaveBeenCalledTimes(1);
    unmount();

    fetchMock.mockClear();
    refreshMock.mockClear();

    render(<RedlineStrip redline={SAMPLE_REDLINE} />);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/history/snap-1/restore",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ paths: [SAMPLE_REDLINE.file.path] }),
        }),
      );
    });
    expect(refreshMock).toHaveBeenCalledTimes(1);
  });
});
