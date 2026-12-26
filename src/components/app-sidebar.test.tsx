// @vitest-environment jsdom
import "@/test/dom";

import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SidebarProvider } from "@/components/ui/sidebar";
import type { OutlineChapter, OutlineSection } from "@/lib/state";
import { AppSidebar } from "./app-sidebar";

const nav = vi.hoisted(() => ({ pathname: "/" }));

vi.mock("next/navigation", () => ({ usePathname: () => nav.pathname, useRouter: () => ({ refresh() {} }) }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));

const section = (id: string, title: string): OutlineSection => ({ id, title, level: 1, state: "empty", todo: 0, words: 0 });
const chapter = (id: string, title: string, sections: OutlineSection[]): OutlineChapter => ({
  id,
  title,
  state: "empty",
  todo: 0,
  words: 0,
  sections,
});

const chapters = [
  chapter("introduction", "Introduction", [section("introduction/motivation", "Motivation")]),
  chapter("literature-review", "Literature Review", [section("literature-background-modalities", "Diagnosis Modalities")]),
  chapter("discussion", "Discussion", [section("discussion/limits", "Limits")]),
];

const sidebar = () => (
  <SidebarProvider>
    <AppSidebar chapters={chapters} title="Thesis" />
  </SidebarProvider>
);

const toggleButton = (title: string) =>
  screen.getByRole("button", { name: `Show sections of ${title}` });

const expanded = (title: string) => toggleButton(title).getAttribute("aria-expanded");

let errors: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  try { expect(errors).not.toHaveBeenCalled(); }
  finally { errors.mockRestore(); }
});

describe("AppSidebar", () => {
  it("links the Experiment Map and marks it active on its page", () => {
    nav.pathname = "/experiments";
    render(sidebar());

    const link = screen.getByRole("link", { name: "Experiment Map" });
    expect(link.getAttribute("href")).toBe("/experiments");
    expect(link.hasAttribute("data-active")).toBe(true);
    expect(screen.getByRole("link", { name: "Map" }).hasAttribute("data-active")).toBe(false);
  });

  it("links Figure Style and marks it active on its page", () => {
    nav.pathname = "/figure-style";
    render(sidebar());

    const link = screen.getByRole("link", { name: "Figure Style" });
    expect(link.getAttribute("href")).toBe("/figure-style");
    expect(link.hasAttribute("data-active")).toBe(true);
    expect(screen.getByRole("link", { name: "Map" }).hasAttribute("data-active")).toBe(false);
  });

  it("opens the chapter the author goes to and logs no error", () => {
    nav.pathname = "/s/introduction";
    const view = render(sidebar());
    expect(expanded("Introduction")).toBe("true");

    nav.pathname = "/s/discussion";
    view.rerender(sidebar());

    expect(expanded("Discussion")).toBe("true");
    expect(expanded("Introduction")).toBe("false");
    expect(errors).not.toHaveBeenCalled();
  });

  it("opens the chapter of a section whose id comes from its label", () => {
    nav.pathname = "/s/literature-background-modalities";
    render(sidebar());

    expect(expanded("Literature Review")).toBe("true");
  });

  it("keeps a chapter the author opened while they move between pages", () => {
    nav.pathname = "/";
    const view = render(sidebar());
    fireEvent.click(screen.getByRole("button", { name: "Show sections of Introduction" }));
    expect(expanded("Introduction")).toBe("true");

    nav.pathname = "/s/discussion";
    view.rerender(sidebar());

    expect(expanded("Introduction")).toBe("true");
    expect(expanded("Discussion")).toBe("true");
  });

  it("renders no theme control in the sidebar", () => {
    nav.pathname = "/";
    render(sidebar());

    expect(screen.queryByRole("switch", { name: "Dark theme" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Theme" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Light theme" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Dark theme" })).toBeNull();
    expect(screen.queryByRole("button", { name: "System theme" })).toBeNull();
  });

  it("shows the active workspace in the sidebar header", async () => {
    nav.pathname = "/";
    vi.stubGlobal("fetch", vi.fn(async (url: string) => Response.json(url === "/api/workspace"
      ? { kind: "open", name: "Test thesis", root: "/tmp/Test thesis", branch: "main", canChoose: false, code: null, next: null }
      : { kind: "off" })));
    try {
      render(sidebar());
      const entry = await screen.findByRole("button", { name: "Workspace: Test thesis, main" });
      expect(entry.closest('[data-sidebar="header"]')).toBeTruthy();
    } finally { vi.unstubAllGlobals(); }
  });

  it("mounts BackupEntry in the sidebar footer when backup is active", async () => {
    nav.pathname = "/";
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({
      kind: "ready",
      lastCheck: "2026-11-29T21:40:00Z",
      lastCopy: {
        folderInDrive: "iCloud Drive › Manuscript Backups › repo-a1b2c3d4",
        capturedAt: "2026-11-29T21:40:00Z",
        pdfBuiltAt: null,
        fileCount: 10,
        historyCount: 0,
      },
      pending: false,
      copying: false,
    })));
    try {
      render(sidebar());
      const history = screen.getByRole("button", { name: "Version history" });
      const backup = await screen.findByRole("button", { name: /iCloud backup/ });
      expect(history.compareDocumentPosition(backup) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(screen.queryByRole("button", { name: /Institutional library/i })).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("mounts McpEntry in the sidebar footer", async () => {
    nav.pathname = "/";
    vi.stubGlobal("fetch", vi.fn(async (url: string) => Response.json(url === "/api/mcp/status"
      ? {
          ok: true,
          server: { name: "manuscript", title: "Manuscript", version: "0.1.0" },
          endpoint: "http://127.0.0.1:3000/api/mcp",
          stdioCommand: "npm run mcp",
          workspace: { status: "open", name: "Test thesis", root: "/tmp/Test thesis", branch: "main" },
          counts: { tools: 27, resources: 6, prompts: 4, skills: 3 },
          activity: { connectedClients: [], lastSeenAt: null, recentCalls: [] },
          clients: [],
        }
      : { kind: "off" })));
    try {
      render(sidebar());
      const entry = await screen.findByRole("button", { name: "Local MCP: Ready · 27 tools" });
      expect(entry.closest('[data-sidebar="footer"]')).toBeTruthy();
    } finally { vi.unstubAllGlobals(); }
  });

  it("hides the institutional library session control when no library proxy is configured", async () => {
    nav.pathname = "/";
    vi.stubGlobal("fetch", vi.fn(async (url: string) => Response.json(url === "/api/research/oxford-session"
      ? { configured: false, session: { kind: "none" }, maxAgeDays: 7, timeMachine: "unknown", busy: false }
      : { kind: "off" })));
    try {
      render(sidebar());
      await new Promise((resolve) => setTimeout(resolve, 25));
      expect(screen.queryByRole("button", { name: /Institutional library/i })).toBeNull();
    } finally { vi.unstubAllGlobals(); }
  });

  it("mounts the institutional library session control in the sidebar footer when a library proxy is configured", async () => {
    nav.pathname = "/";
    vi.stubGlobal("fetch", vi.fn(async (url: string) => Response.json(url === "/api/research/oxford-session"
      ? { configured: true, session: { kind: "none" }, maxAgeDays: 7, timeMachine: "unknown", busy: false }
      : { kind: "off" })));
    try {
      render(sidebar());
      const entry = await screen.findByRole("button", { name: "Institutional library: No saved session" });
      expect(entry.closest('[data-sidebar="footer"]')).toBeTruthy();
    } finally { vi.unstubAllGlobals(); }
  });
});
