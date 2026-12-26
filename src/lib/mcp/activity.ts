export interface McpClientRecord {
  name: string;
  version: string | null;
  protocolVersion: string | null;
  connectedAt: string;
  lastSeenAt: string;
  requests: number;
}

export interface McpActivityEntry {
  id: string;
  method: string;
  toolName: string | null;
  timestamp: string;
  durationMs: number;
  ok: boolean;
  errorSummary: string | null;
}

export interface McpActivitySnapshot {
  connectedClients: McpClientRecord[];
  lastSeenAt: string | null;
  recentCalls: McpActivityEntry[];
}

const MAX_RECENT_CALLS = 50;
const MAX_CLIENTS = 20;
const MAX_NAME_LEN = 80;
const MAX_ERROR_LEN = 160;
const CONTROL_CHARS = /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu;

interface McpActivityStore {
  seq: number;
  lastSeenAt: string | null;
  clients: Map<string, McpClientRecord>;
  recentCalls: McpActivityEntry[];
}

const STORE_KEY = Symbol.for("manuscript.mcp.activity");

function store(): McpActivityStore {
  const globalStore = globalThis as Record<symbol, McpActivityStore | undefined>;
  let current = globalStore[STORE_KEY];
  if (!current) {
    current = { seq: 0, lastSeenAt: null, clients: new Map(), recentCalls: [] };
    globalStore[STORE_KEY] = current;
  }
  return current;
}

function sanitiseText(value: unknown, maxLen: number): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(CONTROL_CHARS, " ").replace(/\s+/g, " ").trim();
  if (!cleaned) return null;
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1)}…` : cleaned;
}

export function recordMcpClient(
  info: { name?: unknown; version?: unknown; protocolVersion?: string | null },
  now = new Date(),
): void {
  const state = store();
  const timestamp = now.toISOString();
  const name = sanitiseText(info.name, MAX_NAME_LEN) ?? "Unknown client";
  const version = sanitiseText(info.version, 40);
  const protocolVersion = sanitiseText(info.protocolVersion, 40);
  const key = `${name}@${version ?? ""}`;
  const existing = state.clients.get(key);
  if (existing) {
    existing.lastSeenAt = timestamp;
    existing.protocolVersion = protocolVersion ?? existing.protocolVersion;
    existing.requests += 1;
  } else {
    state.clients.set(key, {
      name,
      version,
      protocolVersion,
      connectedAt: timestamp,
      lastSeenAt: timestamp,
      requests: 1,
    });
    if (state.clients.size > MAX_CLIENTS) {
      const oldest = [...state.clients.entries()].sort((a, b) => a[1].lastSeenAt.localeCompare(b[1].lastSeenAt))[0];
      if (oldest) state.clients.delete(oldest[0]);
    }
  }
  state.lastSeenAt = timestamp;
}

export function recordMcpCall(input: {
  method: string;
  toolName?: string | null;
  durationMs: number;
  ok: boolean;
  errorSummary?: string | null;
  timestamp?: Date;
}): void {
  const state = store();
  const timestamp = (input.timestamp ?? new Date()).toISOString();
  state.seq += 1;
  const entry: McpActivityEntry = {
    id: `mcp-${state.seq}`,
    method: sanitiseText(input.method, 64) ?? "unknown",
    toolName: sanitiseText(input.toolName, 80),
    timestamp,
    durationMs: Math.max(0, Math.round(input.durationMs)),
    ok: input.ok,
    errorSummary: input.ok ? null : sanitiseText(input.errorSummary, MAX_ERROR_LEN),
  };
  state.recentCalls.unshift(entry);
  if (state.recentCalls.length > MAX_RECENT_CALLS) {
    state.recentCalls.length = MAX_RECENT_CALLS;
  }
  state.lastSeenAt = timestamp;
}

export function getMcpActivity(limit = MAX_RECENT_CALLS): McpActivitySnapshot {
  const state = store();
  const bounded = Math.max(0, Math.min(MAX_RECENT_CALLS, Math.floor(limit)));
  const connectedClients = [...state.clients.values()]
    .sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt))
    .map((client) => ({ ...client }));
  return {
    connectedClients,
    lastSeenAt: state.lastSeenAt,
    recentCalls: state.recentCalls.slice(0, bounded).map((entry) => ({ ...entry })),
  };
}

export function resetMcpActivity(): void {
  const state = store();
  state.seq = 0;
  state.lastSeenAt = null;
  state.clients.clear();
  state.recentCalls.length = 0;
}
