export interface BackupCopy {
  folderInDrive: string;
  capturedAt: string;
  pdfBuiltAt: string | null;
  fileCount: number;
  historyCount: number;
}

export type BackupIssue =
  | "invalid-configuration" | "drive-unavailable" | "permission-denied" | "out-of-space"
  | "project-unavailable" | "experiment-map-unavailable" | "files-changing" | "another-writer" | "mass-deletion"
  | "unrecognised-folder" | "backup-unavailable";

export type BackupStatus =
  | { kind: "off"; reason: "disabled" | "mac-app-only" | "isolated-run"; lastCopy: null }
  | { kind: "checking"; lastCheck: string | null; lastCopy: BackupCopy | null; copying: boolean }
  | { kind: "ready"; lastCheck: string; lastCopy: BackupCopy; pending: boolean; copying: boolean }
  | { kind: "paused"; lastCheck: string | null; lastCopy: BackupCopy | null; reason: BackupIssue; detail?: string };

export type BackupAction = { kind: "now"; acknowledge?: "mass-deletion" } | { kind: "reveal" };
