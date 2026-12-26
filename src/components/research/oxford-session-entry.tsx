"use client";

import { useEffect, useMemo, useState } from "react";
import { AlertCircleIcon, KeyRoundIcon } from "lucide-react";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar";
import { AGE_LIMIT_PRESETS, MAX_AGE_LIMIT_DAYS, MIN_AGE_LIMIT_DAYS, formatSessionAge, patchOxfordSessionSchema, type OxfordSessionStatus, type TimeMachineExclusion } from "@/lib/browser/oxford-session-types";
import { useOxfordSession } from "./use-oxford-session";

const backupStatus: Record<TimeMachineExclusion, string> = {
  excluded: "Excluded from Time Machine",
  included: "Included in Time Machine",
  unknown: "Backup status unknown",
};

function sessionLabel(session: OxfordSessionStatus | undefined, now: number): string {
  switch (session?.kind) {
    case "none": return "No saved session";
    case "unrecorded": return "No recorded sign-in";
    case "forgetting": return "Forget incomplete";
    case "expired": return "Session expired";
    case "recorded": return formatSessionAge(session.signedInAt, now);
    default: return "Checking library session…";
  }
}

const dateTime = (iso: string) => new Date(iso).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "long" });

export function OxfordSessionEntry() {
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [forgotten, setForgotten] = useState(false);
  const [customDraft, setCustomDraft] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const { view, configured, unavailable, refresh, mutating, failure, clearFailure, setMaxAgeDays, forget } = useOxfordSession();

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);

  const session = view?.session;
  const signedIn = session?.kind === "recorded" || session?.kind === "expired" ? session : null;
  const label = unavailable ? "Session status unavailable" : sessionLabel(session, now);
  const days = view?.maxAgeDays;
  const choices: readonly number[] = useMemo(
    () => days != null && !AGE_LIMIT_PRESETS.some((preset) => preset === days)
      ? [...AGE_LIMIT_PRESETS, days].sort((a, b) => a - b)
      : AGE_LIMIT_PRESETS,
    [days],
  );
  const limitItems = useMemo(
    () => [
      ...choices.map((day) => ({ value: String(day), label: day === 1 ? "1 day" : `${day} days` })),
      { value: "custom", label: "Custom…" },
    ],
    [choices],
  );
  const selectValue = customDraft !== null ? "custom" : days != null ? String(days) : null;
  const customLimit = patchOxfordSessionSchema.safeParse({ maxAgeDays: Number(customDraft) });

  function changeOpen(next: boolean) {
    clearFailure();
    setCustomDraft(null);
    setForgotten(false);
    setConfirm(false);
    setNow(Date.now());
    setOpen(next);
    if (next) void refresh();
  }

  function changeConfirmation(next: boolean) {
    clearFailure();
    setConfirm(next);
  }

  if (!configured) return null;

  return (
    <>
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton size="lg" onClick={() => changeOpen(true)} aria-label={`Institutional library: ${label}`} aria-haspopup="dialog" className="h-auto py-1.5">
            <KeyRoundIcon />
            <span className="grid min-w-0 flex-1 text-left leading-tight">
              <span className="truncate text-xs text-muted-foreground">Institutional library</span>
              <span className="truncate text-sm">{label}</span>
            </span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
      <Dialog open={open} onOpenChange={changeOpen}>
        <DialogContent className="sm:max-w-[34rem]">
          <DialogHeader>
            <DialogTitle>Institutional library session</DialogTitle>
            <DialogDescription role="status">{forgotten && session?.kind === "none" ? "Library session forgotten on this Mac." : label}</DialogDescription>
          </DialogHeader>
          <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm [&>dt]:text-muted-foreground">
            {signedIn && <>
              <dt>Last sign-in</dt><dd><time dateTime={signedIn.signedInAt}>{dateTime(signedIn.signedInAt)}</time></dd>
              <dt>Local reuse deadline</dt><dd><time dateTime={signedIn.expiresAt}>{dateTime(signedIn.expiresAt)}</time></dd>
            </>}
            <dt>Backups</dt><dd>{backupStatus[view?.timeMachine ?? "unknown"]}</dd>
          </dl>
          {days === null && (
            <p role="alert" className="flex items-start gap-2 text-sm text-foreground">
              <AlertCircleIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
              <span>The saved age limit is unreadable. Choose a new limit below.</span>
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span>Local reuse limit</span>
            <Select
              items={limitItems}
              value={selectValue}
              disabled={mutating}
              onValueChange={(value) => {
                if (!value) return;
                setForgotten(false);
                clearFailure();
                setCustomDraft(value === "custom" ? "" : null);
                if (value !== "custom") void setMaxAgeDays(Number(value));
              }}
            >
              <SelectTrigger aria-label="Local reuse limit" size="sm">
                <SelectValue placeholder="Choose a limit" />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {limitItems.map((item) => (
                    <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>
          {customDraft !== null && (
            <form className="flex flex-wrap items-center gap-2" onSubmit={async (event) => {
              event.preventDefault();
              if (customLimit.success && await setMaxAgeDays(customLimit.data.maxAgeDays)) setCustomDraft(null);
            }}>
              <Input
                className="w-24 tabular"
                type="number"
                min={MIN_AGE_LIMIT_DAYS}
                max={MAX_AGE_LIMIT_DAYS}
                step={1}
                aria-label="Custom limit in days"
                value={customDraft}
                disabled={mutating}
                onChange={(event) => setCustomDraft(event.target.value)}
              />
              <Button type="submit" disabled={mutating || !customLimit.success}>Save</Button>
            </form>
          )}
          <p className="text-sm text-muted-foreground">Manuscript checks this limit the next time it uses the library. Your institution may ask you to sign in sooner.</p>
          {view?.busy && <p className="text-sm text-muted-foreground">The research browser is busy. Wait for it to finish or skip the current hand-over before forgetting the session.</p>}
          {!confirm && failure && (
            <p role="alert" className="flex items-start gap-2 text-sm text-foreground">
              <AlertCircleIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
              <span>{failure}</span>
            </p>
          )}
          <DialogFooter>
            <Button variant="destructive" disabled={mutating || view?.busy} onClick={() => changeConfirmation(true)}>
              Forget the library session on this Mac
            </Button>
          </DialogFooter>
          <AlertDialog open={confirm} onOpenChange={(next) => { if (!mutating) changeConfirmation(next); }}>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Forget the library session?</AlertDialogTitle>
                <AlertDialogDescription>
                  This closes the research browser and removes local library sign-in cookies and history on this Mac.
                  It does not end sessions on other devices.
                </AlertDialogDescription>
              </AlertDialogHeader>
              {failure && (
                <p role="alert" className="flex items-start gap-2 text-sm text-foreground">
                  <AlertCircleIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
                  <span>{failure}</span>
                </p>
              )}
              <AlertDialogFooter>
                <AlertDialogCancel disabled={mutating}>Cancel</AlertDialogCancel>
                <Button variant="destructive" disabled={mutating} onClick={async () => {
                  if (await forget()) { changeConfirmation(false); setForgotten(true); }
                }}>Forget session</Button>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </DialogContent>
      </Dialog>
    </>
  );
}
