export const snapshotKinds = ["autosave", "manual", "agent-before", "agent-after", "before-restore"] as const;
export type SnapshotKind = typeof snapshotKinds[number];

export interface Snapshot {
  id: string;
  parentId: string | null;
  tree: string;
  kind: SnapshotKind;
  label: string;
  createdAt: string;
  runId?: string;
  conversationId?: string;
  changedPaths: string[];
}

export interface RestoreResult {
  safetySnapshot: Snapshot | null;
  restoredPaths: string[];
  removedPaths: string[];
}

export class HistoryError extends Error {
  constructor(readonly status: 400 | 404 | 409, message: string) {
    super(message);
    this.name = "HistoryError";
  }
}
