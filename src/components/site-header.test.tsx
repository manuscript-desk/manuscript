// @vitest-environment jsdom
import "@/test/dom";

import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { SidebarProvider } from "@/components/ui/sidebar";
import { SWITCH_SIZE_CLASS, SWITCH_TRACK_CLASS } from "@/components/ui/switch";
import { SiteHeader } from "./site-header";
import { ThemeToggle } from "./theme-toggle";

const themeState = vi.hoisted(() => ({
  theme: "system" as string | undefined,
  resolvedTheme: "light" as string | undefined,
  setTheme: vi.fn(),
}));

vi.mock("next-themes", () => ({
  useTheme: () => themeState,
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));

const header = (children?: ReactNode) => (
  <SidebarProvider>
    <SiteHeader crumbs={[{ label: "Map" }]}>{children}</SiteHeader>
  </SidebarProvider>
);

beforeEach(() => {
  themeState.theme = "system";
  themeState.resolvedTheme = "light";
  themeState.setTheme.mockReset();
});

describe("SiteHeader theme switch", () => {
  it("renders the Dark theme switch in the header after page children and inside data-agent-hidden", () => {
    render(header(<button type="button">Go to section</button>));

    const banner = screen.getByRole("banner");
    const search = screen.getByRole("button", { name: "Go to section" });
    const toggle = screen.getByRole("switch", { name: "Dark theme" });

    expect(banner.contains(toggle)).toBe(true);
    expect(search.compareDocumentPosition(toggle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(toggle.closest("[data-agent-hidden]")).not.toBeNull();
  });

  it("renders a divider before the theme switch only when the header has page children", () => {
    const view = render(header());
    expect(screen.getAllByRole("separator")).toHaveLength(1);

    view.rerender(header(<button type="button">Go to section</button>));
    const separators = screen.getAllByRole("separator");
    const search = screen.getByRole("button", { name: "Go to section" });
    const toggle = screen.getByRole("switch", { name: "Dark theme" });

    expect(separators).toHaveLength(2);
    expect(search.compareDocumentPosition(separators[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(separators[1].compareDocumentPosition(toggle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("follows resolvedTheme and saves dark then light when flipped", () => {
    themeState.theme = "system";
    themeState.resolvedTheme = "light";
    const view = render(header());

    const toggle = screen.getByRole("switch", { name: "Dark theme" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");

    fireEvent.click(toggle);
    expect(themeState.setTheme).toHaveBeenNthCalledWith(1, "dark");

    themeState.theme = "dark";
    themeState.resolvedTheme = "dark";
    view.rerender(header());

    expect(toggle.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(toggle);
    expect(themeState.setTheme).toHaveBeenNthCalledWith(2, "light");
  });

  it("shows checked when system resolves to dark and flips to light", () => {
    themeState.theme = "system";
    themeState.resolvedTheme = "dark";
    render(header());

    const toggle = screen.getByRole("switch", { name: "Dark theme" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");

    fireEvent.click(toggle);
    expect(themeState.setTheme).toHaveBeenCalledExactlyOnceWith("light");
  });

  it("renders an aria-hidden switch-sized placeholder track without a switch before mount", () => {
    const container = document.createElement("div");
    container.innerHTML = renderToStaticMarkup(<ThemeToggle />);

    expect(container.querySelector("[data-agent-hidden]")).not.toBeNull();
    expect(container.querySelector('[role="switch"]')).toBeNull();

    const placeholder = container.querySelector('span[aria-hidden="true"]');
    expect(placeholder).not.toBeNull();
    expect(placeholder?.hasAttribute("data-unchecked")).toBe(true);
    for (const cls of [...SWITCH_TRACK_CLASS.split(" "), ...SWITCH_SIZE_CLASS.default.split(" ")]) {
      expect(placeholder?.classList.contains(cls)).toBe(true);
    }
  });
});

describe("SiteHeader breadcrumbs", () => {
  it("sets title attributes on every breadcrumb and exposes parent sections in the overflow menu", () => {
    render(
      <SidebarProvider>
        <SiteHeader
          crumbs={[
            { label: "Map", href: "/" },
            { label: "Literature Review", href: "/s/literature" },
            { label: "Background", href: "/s/literature/background" },
            { label: "Diagnosis Modalities" },
          ]}
        />
      </SidebarProvider>,
    );

    expect(screen.getByRole("link", { name: "Map" }).getAttribute("title")).toBe("Map");
    expect(screen.getByRole("link", { name: "Literature Review" }).getAttribute("title")).toBe("Literature Review");
    expect(screen.getByRole("link", { name: "Background" }).getAttribute("title")).toBe("Background");
    const current = screen.getByText("Diagnosis Modalities");
    expect(current.getAttribute("title")).toBe("Diagnosis Modalities");
    expect(current.getAttribute("aria-current")).toBe("page");

    const menuTrigger = screen.getByRole("button", { name: "Show parent sections" });
    expect(menuTrigger.getAttribute("title")).toBe("Map › Literature Review › Background");
  });

  it("reserves readable minimum width for the current breadcrumb, collapses ancestors earlier, and keeps right controls shrink-0", () => {
    render(
      <SidebarProvider>
        <SiteHeader
          crumbs={[
            { label: "Map", href: "/" },
            { label: "Literature Review", href: "/s/literature" },
            { label: "Diagnosis Modalities" },
          ]}
        >
          <button type="button" aria-label="Go to section">
            <span>Go to section</span>
            <kbd>⌘K</kbd>
          </button>
        </SiteHeader>
      </SidebarProvider>,
    );

    const current = screen.getByText("Diagnosis Modalities");
    expect(current.className).toContain("min-w-[6rem]");
    expect(current.closest("li")?.className).toContain("min-w-[6rem]");

    const mapCrumb = screen.getByRole("link", { name: "Map" }).closest("li");
    expect(mapCrumb?.className).toContain("@xl:inline-flex");

    const middleCrumb = screen.getByRole("link", { name: "Literature Review" }).closest("li");
    expect(middleCrumb?.className).toContain("@3xl:inline-flex");

    const search = screen.getByRole("button", { name: "Go to section" });
    expect(search.parentElement?.className).toContain("shrink-0");
    expect(search.parentElement?.className).toContain("@max-2xl:[&_button[aria-label='Go_to_section']>span]:hidden");

    const themeWrapper = screen.getByRole("switch", { name: "Dark theme" }).closest("[data-agent-hidden]");
    expect(themeWrapper?.className).toContain("shrink-0");
  });
});
