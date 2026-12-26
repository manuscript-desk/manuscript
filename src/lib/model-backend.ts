/**
 * Minimal zero-dependency seam for an optional bring-your-own-key model backend.
 * Manuscript ships MCP-first with no built-in model SDKs; until BYOK is configured,
 * callers receive `noModelBackend` (`kind: "none"`).
 */
export interface ModelBackendNone {
  readonly kind: "none";
  readonly available: false;
}

export interface ModelBackendByok {
  readonly kind: "byok";
  readonly available: true;
  completeJson?<T>(input: { system: string; prompt: string; signal?: AbortSignal }): Promise<T>;
}

export type ModelBackend = ModelBackendNone | ModelBackendByok;

export const noModelBackend: ModelBackendNone = Object.freeze({
  kind: "none",
  available: false,
});

export function getModelBackend(): ModelBackend {
  return noModelBackend;
}
