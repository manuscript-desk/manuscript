import { z } from "zod";
import type { Channel } from "../net/host-policy";

// The app writes every word the author reads about a hand-over, so the reason and the goal are closed unions.
export type HandoverReason = "sign-in" | "pick-pdf";
export type HandoverGoal = { kind: "reach-library-content" } | { kind: "download-pdf" };
export type HandoverOutcome = "reached" | "downloaded" | "skipped" | "window-closed" | "stopped" | "backstop";

interface HandoverBase {
  readonly id: string;
  // The sign-in host the wall refused, or the host the tab sat on; a label, never a URL.
  readonly host: string;
  readonly openedAt: string;
  // The desk shows the line, and places the window beside itself, only once a hand-over is still open after a quiet period.
  readonly shown: boolean;
}
export type Handover = HandoverBase & (
  | { readonly reason: "sign-in"; readonly goal: { kind: "reach-library-content" } }
  | { readonly reason: "pick-pdf"; readonly goal: { kind: "download-pdf" } }
);

export type SessionState =
  | { kind: "stopped" }
  | { kind: "starting" }
  | { kind: "ready"; pid: number }
  | { kind: "busy"; pid: number; host: string }
  | { kind: "library"; pid: number; host: string }
  | { kind: "author"; pid: number; host: string; handover: Handover }
  | { kind: "crashed"; pid: number }
  | { kind: "closing" };

export type SessionEvent =
  | { type: "start" | "finish" | "crash" | "close" | "closed" }
  | { type: "launched"; pid: number }
  | { type: "work" | "library"; host: string }
  | { type: "handover-open"; handover: Handover }
  | { type: "handover-shown"; id: string }
  | { type: "handover-close"; id: string; outcome: HandoverOutcome };

const GOAL_OUTCOME: Readonly<Record<HandoverGoal["kind"], HandoverOutcome>> = { "reach-library-content": "reached", "download-pdf": "downloaded" };

export function transition(state: SessionState, event: SessionEvent): SessionState {
  switch (event.type) {
    case "start": if (state.kind === "stopped") return { kind: "starting" }; break;
    case "launched": if (state.kind === "starting") return { kind: "ready", pid: event.pid }; break;
    case "work": if (state.kind === "ready") return { kind: "busy", pid: state.pid, host: event.host }; break;
    case "library": if (state.kind === "ready") return { kind: "library", pid: state.pid, host: event.host }; break;
    case "handover-open":
      if (state.kind === "library" && !event.handover.shown) return { kind: "author", pid: state.pid, host: state.host, handover: event.handover };
      break;
    case "handover-shown":
      if (state.kind === "author" && state.handover.id === event.id && !state.handover.shown) return { ...state, handover: { ...state.handover, shown: true } };
      break;
    case "handover-close": {
      if (state.kind !== "author" || state.handover.id !== event.id) break;
      const success = Object.values(GOAL_OUTCOME).includes(event.outcome);
      if (success && GOAL_OUTCOME[state.handover.goal.kind] !== event.outcome) break;
      return { kind: "library", pid: state.pid, host: state.host };
    }
    case "finish": if (state.kind === "busy" || state.kind === "library") return { kind: "ready", pid: state.pid }; break;
    case "crash":
      if (state.kind === "ready" || state.kind === "busy" || state.kind === "library" || state.kind === "author") return { kind: "crashed", pid: state.pid };
      break;
    case "close": if (state.kind === "starting" || state.kind === "ready" || state.kind === "crashed") return { kind: "closing" }; break;
    case "closed": if (state.kind === "closing") return { kind: "stopped" }; break;
  }
  throw new Error(`Illegal research browser transition: ${state.kind} + ${event.type}.`);
}

export function livePid(state: SessionState): number | undefined {
  return state.kind === "ready" || state.kind === "busy" || state.kind === "library" || state.kind === "author" ? state.pid : undefined;
}

// The proxy channel is derived from the state, so sign-in hosts are reachable only while the author holds the window for a sign-in.
export function channelOf(state: SessionState): Exclude<Channel, "fetch"> {
  switch (state.kind) {
    case "author": return state.handover.reason === "sign-in" ? "browser-author" : "browser-library";
    case "library": return "browser-library";
    case "stopped": case "starting": case "ready": case "busy": case "crashed": case "closing": return "browser-agent";
  }
}

// A refused host is shown to the author as a label of letters, digits, dots and hyphens; anything else, such as an IPv6 literal, is never stored.
const HOST_LABEL = /^[a-z0-9.-]{1,253}$/;
export const hostLabel = (host: string) => HOST_LABEL.test(host);

// What GET /api/research/session returns: no URL, no page text, only the hand-over the desk shows and the hosts the wall refused during it.
export type SessionView =
  | { state: "idle" }
  | { state: "working" }
  | { state: "waiting"; handover: { id: string; reason: HandoverReason; since: string }; refused: string[] };

export const sessionView = z.discriminatedUnion("state", [
  z.object({ state: z.literal("idle") }).strict(),
  z.object({ state: z.literal("working") }).strict(),
  z.object({
    state: z.literal("waiting"),
    handover: z.object({ id: z.string().min(1).max(64), reason: z.enum(["sign-in", "pick-pdf"]), since: z.string().max(64) }).strict(),
    refused: z.array(z.string().regex(HOST_LABEL)).max(5),
  }).strict(),
]) satisfies z.ZodType<SessionView>;

export function viewOf(state: SessionState, refused: readonly string[] = []): SessionView {
  if (state.kind === "author" && state.handover.shown) {
    return { state: "waiting", handover: { id: state.handover.id, reason: state.handover.reason, since: state.handover.openedAt }, refused: [...refused] };
  }
  return state.kind === "busy" || state.kind === "library" || state.kind === "author" ? { state: "working" } : { state: "idle" };
}
