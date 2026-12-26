"use client";

import { useState } from "react";
import { AlertCircleIcon, CloudAlertIcon, CloudIcon, CloudOffIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar";
import type { BackupIssue } from "@/lib/backup/types";
import { useBackup } from "./use-backup";

const ISSUES: Record<BackupIssue, string> = {
  "invalid-configuration": "The backup folder setting is invalid. Check MANUSCRIPT_BACKUP_DIR and restart Manuscript.",
  "drive-unavailable": "iCloud Drive is unavailable. Turn it on in System Settings, then try again.",
  "permission-denied": "Manuscript cannot access the backup folder. Check its permissions in Finder, then try again.",
  "out-of-space": "There is not enough space for the backup. Free some space, then try again.",
  "project-unavailable": "Manuscript cannot read the project or find thesis/main.tex. Check that the project folder is available.",
  "files-changing": "Project files changed while being read. Manuscript will try again.",
  "experiment-map-unavailable": "Manuscript could not read a valid Experiment Map. The previous backup was kept. Check the board before trying again.",
  "another-writer": "Another Manuscript process is backing up this checkout. Wait for it to finish, then try again.",
  "mass-deletion": "Many files were removed or thesis/main.tex was emptied. Your last backup was kept. Check the project, or click Back up now to accept these removals. The previous copy moves to History, where pruning can remove it within the next few backups, so copy anything you need first.",
  "unrecognised-folder": "The backup folder contains unexpected files or metadata. Your files were left in place. Check the folder in Finder.",
  "backup-unavailable": "Manuscript could not complete the backup. Check that the backup folder is available, then try again.",
};

const timeOnly = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
const fullTime = (iso: string) => new Date(iso).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });

export function BackupEntry() {
  const [open, setOpen] = useState(false);
  const { status, busy, failure, act } = useBackup();
  if (!status || status.kind === "off") return null;

  const copying = busy === "now" || (status.kind !== "paused" && status.copying);
  const paused = status.kind === "paused";
  const Icon = paused ? (status.reason === "drive-unavailable" ? CloudOffIcon : CloudAlertIcon) : CloudIcon;
  const label = copying ? "Backing up…" : paused ? "Backup paused"
    : status.kind === "ready" ? `Backed up ${timeOnly(status.lastCopy.capturedAt)}` : "Checking backup";
  const summary = copying ? "Manuscript is checking and copying your files."
    : paused ? status.detail ?? ISSUES[status.reason]
    : status.kind === "checking" ? "Manuscript is checking for the first backup."
    : status.pending ? "Changes are waiting to be backed up." : "Your backup is up to date.";
  const showFinder = !(paused && (status.reason === "drive-unavailable" || status.reason === "invalid-configuration"));
  const copy = status.lastCopy;
  return (
    <>
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton size="lg" onClick={() => setOpen(true)} aria-haspopup="dialog" className="h-auto py-1.5">
            <Icon />
            <span className="grid min-w-0 flex-1 text-left leading-tight">
              <span className="truncate text-xs text-muted-foreground">iCloud backup</span>
              <span className="flex items-center gap-1.5 truncate text-sm"><span className="truncate">{label}</span></span>
            </span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-[34rem]">
          <DialogHeader>
            <DialogTitle>iCloud backup</DialogTitle>
            <DialogDescription role="status">{summary}</DialogDescription>
          </DialogHeader>
          {copy && (
            <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm [&>dt]:text-muted-foreground">
              <dt>Location</dt><dd className="break-words">{copy.folderInDrive}</dd>
              <dt>Last backup</dt><dd>{fullTime(copy.capturedAt)}</dd>
              <dt>Latest PDF build</dt><dd>{copy.pdfBuiltAt ? fullTime(copy.pdfBuiltAt) : "No PDF built yet"}</dd>
              <dt>Project files</dt><dd className="tabular">{copy.fileCount.toLocaleString("en-GB")}</dd>
              <dt>History copies</dt><dd className="tabular">{copy.historyCount.toLocaleString("en-GB")}</dd>
            </dl>
          )}
          <p className="text-sm text-muted-foreground">
            In Finder or the Files app on iPhone, open <code>Latest/Manuscript.pdf</code> to read the last built PDF.
            To recover a file, copy it from <code>Latest/</code> or a dated folder in <code>History/</code> back to your project.
            To recover the Experiment Map, import the saved <code>manuscript/canvas</code> folder into a workspace with no board.
          </p>
          {failure && <p role="alert" className="flex items-start gap-2 text-sm text-foreground"><AlertCircleIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" /><span>{failure}</span></p>}
          <DialogFooter>
            {showFinder && <Button variant="outline" disabled={!copy || busy !== null} onClick={() => { void act({ kind: "reveal" }); }}>Show in Finder</Button>}
            <Button disabled={copying || busy !== null} onClick={() => {
              void act(paused && status.reason === "mass-deletion" && !status.detail ? { kind: "now", acknowledge: "mass-deletion" } : { kind: "now" });
            }}>Back up now</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
