// @vitest-environment jsdom
import "@/test/dom";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HandoverLine } from "./handover-line";
import { getDeskAgent } from "@/lib/desk-agent";
const fixture: { active: boolean; session: unknown; side: string | null } = { active: false, session: { state: "idle" }, side: "right" };
const posts: {url: string; body: Record<string, unknown>}[] = [];
const renderPanel = () => render(<HandoverLine active={fixture.active} />);
const labels = (agent: NonNullable<ReturnType<typeof getDeskAgent>>) => agent.snapshot().map((c) => c.label);
beforeEach(() => {
  fixture.active = false; fixture.session = { state: "idle" }; fixture.side = "right"; posts.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") { posts.push({ url, body: JSON.parse(String(init.body)) }); return Response.json({ side: fixture.side }); }
    return Response.json(fixture.session);
  }));
});
afterEach(() => vi.unstubAllGlobals());
describe("the research hand-over", () => {
  const handover = { id: "5b0c8f8e-6a3c-4a51-9d0f-2f5f8f6d3a11", reason: "sign-in", since: "2026-11-26T12:00:00.000Z" };
  const desk = { window: { left: 100, top: 60, width: 1400, height: 900 }, screen: { left: 0, top: 25, width: 2560, height: 1390 } };
  const shows = () => posts.filter((post) => post.url === "/api/research/handover");
  const own = { screenX: 100, screenY: 60, outerWidth: 1400, outerHeight: 900 };
  const area = { availLeft: 0, availTop: 25, availWidth: 2560, availHeight: 1390 };
  const saved = Object.fromEntries(Object.keys(own).map((key) => [key, Object.getOwnPropertyDescriptor(window, key)]));
  beforeEach(() => {
    for (const [key, value] of Object.entries(own)) Object.defineProperty(window, key, { value, configurable: true });
    for (const [key, value] of Object.entries(area)) Object.defineProperty(window.screen, key, { value, configurable: true });
  });
  afterEach(() => {
    for (const [key, descriptor] of Object.entries(saved)) if (descriptor) Object.defineProperty(window, key, descriptor);
    for (const key of Object.keys(area)) Reflect.deleteProperty(window.screen, key);
  });

  it("shows one line while the agent waits, with author-only buttons off the agent's page", async () => {
    fixture.active = true;
    fixture.session = { state: "waiting", handover, refused: ["mfa.detour.test"] };
    renderPanel();
    const agent = getDeskAgent()!;
    const line = await screen.findByRole("status", { name: "Research hand-over" });
    await waitFor(() => expect(line.textContent).toContain("Sign in to the institutional library in the research window on the right, and type the one-time code there when it asks. The agent is waiting."));
    expect(line.textContent).toContain("Saving in the LaTeX tab waits while the agent waits.");
    expect(line.textContent).toContain("The wall refused mfa.detour.test during the library sign-in. If the sign-in cannot go on, press Skip.");
    expect(line.textContent).not.toContain("MANUSCRIPT_WEB_HOSTS");
    const seen = labels(agent);
    for (const hidden of ["Skip", "Show window", "Research hand-over"]) expect(seen).not.toContain(hidden);
    expect(shows().map((post) => post.body)).toEqual([{ id: handover.id, action: "show", desk }]);
    await waitFor(() => expect((screen.getByRole("button", { name: "Show window" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Show window" }));
    await waitFor(() => expect(shows().map((post) => post.body.action)).toEqual(["show", "show"]));
    expect(shows()[1].body).toEqual({ id: handover.id, action: "show", desk });
    await waitFor(() => expect((screen.getByRole("button", { name: "Skip" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    await waitFor(() => expect(shows().map((post) => post.body.action)).toEqual(["show", "show", "skip"]));
    expect(shows()[2].body).toEqual({ id: handover.id, action: "skip" });
    expect(await agent.act({ steps: [{ ref: "Skip", action: "press" }] })).toMatchObject({ ok: false });
  });

  it("names the side the window took, and no side when the desk could not give its place or the window stayed where it was", async () => {
    fixture.active = true;
    fixture.session = { state: "waiting", handover, refused: [] };
    fixture.side = "left";
    const { unmount } = renderPanel();
    const line = await screen.findByRole("status", { name: "Research hand-over" });
    await waitFor(() => expect(line.textContent).toContain("Sign in to the institutional library in the research window on the left, and type the one-time code there when it asks."));
    unmount();
    posts.length = 0;
    fixture.side = null;
    Object.defineProperty(window.screen, "availWidth", { value: 0, configurable: true });
    const again = renderPanel();
    const placeless = await screen.findByRole("status", { name: "Research hand-over" });
    await waitFor(() => expect(shows().map((post) => post.body)).toEqual([{ id: handover.id, action: "show" }]));
    expect(placeless.textContent).toContain("Sign in to the institutional library in the research window, and type the one-time code there when it asks. The agent is waiting.");
    again.unmount();
  });

  it("asks the author to pick the PDF, and shows nothing while no hand-over is open or no run works", async () => {
    fixture.active = true;
    fixture.session = { state: "waiting", handover: { ...handover, reason: "pick-pdf" }, refused: [] };
    const { unmount } = renderPanel();
    const line = await screen.findByRole("status", { name: "Research hand-over" });
    await waitFor(() => expect(line.textContent).toContain("Open the PDF in the research window on the right. The agent is waiting."));
    fixture.session = { state: "working" };
    await waitFor(() => expect(screen.queryByRole("status", { name: "Research hand-over" })).toBeNull(), { timeout: 3000 });
    unmount();
  });

  it("does not ask for the session while no run works", async () => {
    renderPanel();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).startsWith("/api/research/session"))).toBe(false);
  });
});
