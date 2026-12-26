import { beforeEach, expect, it } from "vitest";
import { getMcpActivity, recordMcpCall, recordMcpClient, resetMcpActivity } from "./activity";

beforeEach(() => {
  resetMcpActivity();
});

it("records client initialisations, sanitises control characters and keeps newest first", () => {
  recordMcpClient({ name: "Claude Code\n", version: "1.2.3", protocolVersion: "2025-11-25" }, new Date("2026-12-22T10:00:00.000Z"));
  recordMcpClient({ name: "Cursor", version: "0.50.0", protocolVersion: "2025-11-25" }, new Date("2026-12-22T10:05:00.000Z"));
  recordMcpClient({ name: "Claude Code", version: "1.2.3", protocolVersion: "2026-07-28" }, new Date("2026-12-22T10:10:00.000Z"));

  const snapshot = getMcpActivity();
  expect(snapshot.lastSeenAt).toBe("2026-12-22T10:10:00.000Z");
  expect(snapshot.connectedClients).toEqual([
    {
      name: "Claude Code",
      version: "1.2.3",
      protocolVersion: "2026-07-28",
      connectedAt: "2026-12-22T10:00:00.000Z",
      lastSeenAt: "2026-12-22T10:10:00.000Z",
      requests: 2,
    },
    {
      name: "Cursor",
      version: "0.50.0",
      protocolVersion: "2025-11-25",
      connectedAt: "2026-12-22T10:05:00.000Z",
      lastSeenAt: "2026-12-22T10:05:00.000Z",
      requests: 1,
    },
  ]);
});

it("bounds the ring buffer at 50 calls and truncates long error summaries", () => {
  for (let index = 0; index < 60; index += 1) {
    recordMcpCall({
      method: "tools/call",
      toolName: `tool_${index}`,
      durationMs: index + 0.6,
      ok: index % 2 === 0,
      errorSummary: index % 2 === 0 ? "ignored" : `Failure\n${"x".repeat(220)}`,
      timestamp: new Date(1_700_000_000_000 + index * 1000),
    });
  }

  const snapshot = getMcpActivity();
  expect(snapshot.recentCalls).toHaveLength(50);
  expect(snapshot.recentCalls[0]).toMatchObject({
    method: "tools/call",
    toolName: "tool_59",
    durationMs: 60,
    ok: false,
  });
  expect(snapshot.recentCalls[0].errorSummary?.length).toBeLessThanOrEqual(160);
  expect(snapshot.recentCalls[0].errorSummary).not.toContain("\n");
  expect(snapshot.recentCalls[1]).toMatchObject({
    toolName: "tool_58",
    ok: true,
    errorSummary: null,
  });
  expect(snapshot.recentCalls.at(-1)?.toolName).toBe("tool_10");
  expect(getMcpActivity(5).recentCalls).toHaveLength(5);
});
