// @vitest-environment jsdom
import "@/test/dom";

import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Switch } from "./switch";

const UNCHECKED_TRACK_CLASSES = [
  "rounded-[var(--e2-radius-control)]",
  "border",
  "border-[var(--e2-border-control)]",
  "data-unchecked:bg-[var(--e2-surface)]",
];

describe("Switch", () => {
  it("applies the default size and unchecked track classes", () => {
    render(<Switch aria-label="Default switch" />);

    const root = screen.getByRole("switch", { name: "Default switch" });
    expect(root.getAttribute("data-size")).toBe("default");
    expect(root.hasAttribute("data-unchecked")).toBe(true);
    expect(root.classList.contains("h-[18.4px]")).toBe(true);
    expect(root.classList.contains("w-[32px]")).toBe(true);
    for (const cls of UNCHECKED_TRACK_CLASSES) {
      expect(root.classList.contains(cls)).toBe(true);
    }
  });

  it("applies the sm size and unchecked track classes", () => {
    render(<Switch size="sm" aria-label="Small switch" />);

    const root = screen.getByRole("switch", { name: "Small switch" });
    expect(root.getAttribute("data-size")).toBe("sm");
    expect(root.hasAttribute("data-unchecked")).toBe(true);
    expect(root.classList.contains("h-[14px]")).toBe(true);
    expect(root.classList.contains("w-[24px]")).toBe(true);
    for (const cls of UNCHECKED_TRACK_CLASSES) {
      expect(root.classList.contains(cls)).toBe(true);
    }
  });

  it("applies the checked track class and data-checked attribute when checked", () => {
    render(<Switch aria-label="Checked switch" checked onCheckedChange={() => undefined} />);

    const root = screen.getByRole("switch", { name: "Checked switch" });
    expect(root.getAttribute("aria-checked")).toBe("true");
    expect(root.hasAttribute("data-checked")).toBe(true);
    expect(root.classList.contains("data-checked:bg-[var(--e2-primary)]")).toBe(true);
  });
});
