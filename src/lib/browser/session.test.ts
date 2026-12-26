import { expect, it } from "vitest";
import { channelOf, hostLabel, livePid, sessionView, transition, viewOf, type Handover, type SessionEvent, type SessionState } from "./session";

const signIn: Handover = { id: "h1", reason: "sign-in", goal: { kind: "reach-library-content" }, host: "idp.signin.test", openedAt: "2026-11-26T12:00:00.000Z", shown: false };
const pick: Handover = { id: "h2", reason: "pick-pdf", goal: { kind: "download-pdf" }, host: "www-thelancet-com.proxy.library.test", openedAt: "2026-11-26T12:01:00.000Z", shown: false };
const states: SessionState[] = [
  { kind: "stopped" }, { kind: "starting" }, { kind: "ready", pid: 42 }, { kind: "busy", pid: 42, host: "who.int" },
  { kind: "library", pid: 42, host: "proxy.library.test" }, { kind: "author", pid: 42, host: "proxy.library.test", handover: signIn },
  { kind: "author", pid: 42, host: "proxy.library.test", handover: pick }, { kind: "crashed", pid: 42 }, { kind: "closing" },
];

it("carries the live Chrome through launch, work, crash and cleanup", () => {
  let state: SessionState = { kind: "stopped" };
  const step = (event: SessionEvent) => { state = transition(state, event); return state; };
  expect(() => transition(state, { type: "work", host: "who.int" })).toThrow("Illegal");
  expect(step({ type: "start" })).toEqual({ kind: "starting" });
  expect(livePid(state)).toBeUndefined();
  expect(step({ type: "launched", pid: 42 })).toEqual({ kind: "ready", pid: 42 });
  expect(step({ type: "work", host: "who.int" })).toEqual({ kind: "busy", pid: 42, host: "who.int" });
  expect(livePid(state)).toBe(42);
  for (const event of [{ type: "work", host: "who.int" }, { type: "library", host: "x" }, { type: "close" }, { type: "start" }, { type: "handover-open", handover: signIn }] as const) expect(() => transition(state, event)).toThrow("Illegal");
  expect(step({ type: "crash" })).toEqual({ kind: "crashed", pid: 42 });
  expect(livePid(state)).toBeUndefined();
  expect(() => transition(state, { type: "finish" })).toThrow("Illegal");
  expect(step({ type: "close" })).toEqual({ kind: "closing" });
  expect(step({ type: "closed" })).toEqual({ kind: "stopped" });
});

it("ends a failed launch and an idle close only through closing", () => {
  expect(transition(transition({ kind: "starting" }, { type: "close" }), { type: "closed" })).toEqual({ kind: "stopped" });
  expect(transition({ kind: "ready", pid: 7 }, { type: "close" })).toEqual({ kind: "closing" });
  expect(() => transition({ kind: "starting" }, { type: "crash" })).toThrow("Illegal");
  for (const state of states.filter((state) => state.kind !== "closing")) expect(() => transition(state, { type: "closed" }), state.kind).toThrow("Illegal");
});

it("opens a hand-over only from the library route, shows it once and returns to the route", () => {
  const library = transition({ kind: "ready", pid: 9 }, { type: "library", host: "proxy.library.test" });
  expect(library).toEqual({ kind: "library", pid: 9, host: "proxy.library.test" });
  expect(livePid(library)).toBe(9);
  for (const state of states.filter((state) => state.kind !== "library")) expect(() => transition(state, { type: "handover-open", handover: signIn }), state.kind).toThrow("Illegal");
  expect(() => transition(library, { type: "handover-open", handover: { ...signIn, shown: true } })).toThrow("Illegal");
  const author = transition(library, { type: "handover-open", handover: signIn });
  expect(author).toEqual({ kind: "author", pid: 9, host: "proxy.library.test", handover: signIn });
  for (const event of [{ type: "finish" }, { type: "close" }, { type: "work", host: "who.int" }, { type: "library", host: "x" }, { type: "handover-open", handover: pick }, { type: "handover-shown", id: "other" }] as const) {
    expect(() => transition(author, event), event.type).toThrow("Illegal");
  }
  const shown = transition(author, { type: "handover-shown", id: "h1" });
  expect(shown).toMatchObject({ kind: "author", handover: { id: "h1", shown: true } });
  expect(() => transition(shown, { type: "handover-shown", id: "h1" })).toThrow("Illegal");
  expect(() => transition(shown, { type: "handover-close", id: "other", outcome: "skipped" })).toThrow("Illegal");
  expect(() => transition(shown, { type: "handover-close", id: "h1", outcome: "downloaded" })).toThrow("Illegal");
  for (const outcome of ["reached", "skipped", "window-closed", "stopped", "backstop"] as const) {
    expect(transition(shown, { type: "handover-close", id: "h1", outcome }), outcome).toEqual(library);
  }
  const picking = transition(library, { type: "handover-open", handover: pick });
  expect(() => transition(picking, { type: "handover-close", id: "h2", outcome: "reached" })).toThrow("Illegal");
  expect(transition(picking, { type: "handover-close", id: "h2", outcome: "downloaded" })).toEqual(library);
  expect(transition(picking, { type: "crash" })).toEqual({ kind: "crashed", pid: 9 });
  expect(transition(library, { type: "finish" })).toEqual({ kind: "ready", pid: 9 });
});

it.each(states)("reaches sign-in hosts only while the author holds a sign-in in $kind", (state) => {
  const expected = state.kind === "author" ? (state.handover.reason === "sign-in" ? "browser-author" : "browser-library") : state.kind === "library" ? "browser-library" : "browser-agent";
  expect(channelOf(state)).toBe(expected);
});

it("shows the desk a hand-over only once it is shown, with no URL or page text", () => {
  const author: SessionState = { kind: "author", pid: 1, host: "idp.signin.test", handover: signIn };
  expect(viewOf(author)).toEqual({ state: "working" });
  const view = viewOf({ ...author, handover: { ...signIn, shown: true } }, ["mfa.detour.test"]);
  expect(view).toEqual({ state: "waiting", handover: { id: "h1", reason: "sign-in", since: signIn.openedAt }, refused: ["mfa.detour.test"] });
  expect(JSON.stringify(view)).not.toContain("idp.signin");
  expect(sessionView.parse(view)).toEqual(view);
  expect(viewOf({ kind: "ready", pid: 1 })).toEqual({ state: "idle" });
  expect(viewOf({ kind: "library", pid: 1, host: "x" })).toEqual({ state: "working" });
  for (const bad of [{ state: "waiting", handover: { id: "h", reason: "type-password", since: "" }, refused: [] }, { state: "waiting", handover: { id: "h", reason: "sign-in", since: "" }, refused: ["https://evil/"] }, { state: "idle", extra: 1 }]) {
    expect(sessionView.safeParse(bad).success).toBe(false);
  }
});

it("takes as a refused-host label only what the desk's schema takes", () => {
  const waiting = (refused: string[]) => viewOf({ kind: "author", pid: 42, host: "proxy.library.test", handover: { ...signIn, shown: true } }, refused);
  for (const host of ["mfa.detour.test", "xn--bcher-kva.example", "a".repeat(253)]) {
    expect(hostLabel(host), host).toBe(true);
    expect(sessionView.safeParse(waiting([host])).success, host).toBe(true);
  }
  for (const host of ["a_b.detour.test", "[::1]", "Upper.example", "", "a".repeat(254)]) {
    expect(hostLabel(host), host).toBe(false);
    expect(sessionView.safeParse(waiting([host])).success, host).toBe(false);
  }
});
