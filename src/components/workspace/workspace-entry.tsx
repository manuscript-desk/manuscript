"use client";

import { useEffect, useId, useState, type FormEvent } from "react";
import { AlertCircleIcon, FolderOpenIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar";
import type { ChooseResult, WorkspaceStatus } from "@/lib/workspace";

type State = WorkspaceStatus | { kind: "loading" | "failed" };
type Submission = { kind: "saving" } | { kind: "saved" | "failed"; message: string };
const endpoint = "/api/workspace";
const saveFailed = "The workspace choice could not be saved.";

async function readStatus(signal?: AbortSignal): Promise<WorkspaceStatus> {
  const response = await fetch(endpoint, { cache: "no-store", signal });
  if (!response.ok) throw new Error("Workspace status unavailable");
  return response.json();
}

export function WorkspaceEntry() {
  const [state, setState] = useState<State>({ kind: "loading" });
  const [root, setRoot] = useState("");
  const [submission, setSubmission] = useState<Submission | null>(null);
  const input = useId();

  useEffect(() => {
    const controller = new AbortController();
    void readStatus(controller.signal).then(
      (status) => { if (!controller.signal.aborted) setState(status); },
      () => { if (!controller.signal.aborted) setState({ kind: "failed" }); },
    );
    return () => controller.abort();
  }, []);

  async function choose(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!root || submission?.kind === "saving") return;
    setSubmission({ kind: "saving" });
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ root }),
      });
      const result: ChooseResult = await response.json();
      if (!response.ok || !result.ok) {
        setSubmission({ kind: "failed", message: result.ok ? saveFailed : result.detail ?? saveFailed });
        return;
      }
      setRoot("");
      if (state.kind === "open") setState({ ...state, next: result.opens === "at-next-start" ? result.root : null });
      else void readStatus().then(setState, () => setState({ kind: "failed" }));
      setSubmission({
        kind: "saved",
        message: result.opens === "at-next-start" ? "Restart Manuscript to open the chosen folder."
          : state.kind === "open" ? "This workspace is already open." : "Workspace saved. Reload the page to open it.",
      });
    } catch {
      setSubmission({ kind: "failed", message: saveFailed });
    }
  }

  const label = state.kind === "open" ? ["Workspace: " + state.name, state.branch, state.code && "different checkout"].filter(Boolean).join(", ")
    : state.kind === "loading" ? "Checking workspace" : "Workspace unavailable";
  return (
    <Dialog>
      <SidebarMenu>
        <SidebarMenuItem>
          <DialogTrigger aria-label={label} render={<SidebarMenuButton size="lg" className="h-auto py-1.5" />}>
            <FolderOpenIcon />
            <span className="grid min-w-0 flex-1 text-left leading-tight">
              <span className="text-xs text-muted-foreground">Workspace</span>
              <span className="truncate font-medium" title={state.kind === "open" ? state.name : undefined}>
                {state.kind === "open" ? state.name : state.kind === "loading" ? "Checking workspace" : "Workspace unavailable"}
              </span>
              {state.kind === "open" && (
                <>
                  <span className="truncate text-xs text-muted-foreground" title={state.branch ?? undefined}>{state.branch ?? "No Git branch"}</span>
                  {state.code && <Badge variant="outline" className="mt-1 w-fit">Different checkout</Badge>}
                </>
              )}
            </span>
          </DialogTrigger>
        </SidebarMenuItem>
      </SidebarMenu>
      <DialogContent className="sm:max-w-[34rem]">
        <DialogHeader>
          <DialogTitle>Workspace</DialogTitle>
          <DialogDescription>
            {state.kind === "open" ? "The thesis folder Manuscript is using." : state.kind === "unavailable" ? state.detail
              : state.kind === "loading" ? "Checking the active workspace." : "Manuscript could not check the active workspace."}
          </DialogDescription>
        </DialogHeader>
        {(state.kind === "open" || state.kind === "unavailable") && (
          <>
            <dl className="grid gap-1 text-sm [&>dd]:mb-2 [&>dd]:break-all [&>dt]:text-muted-foreground">
              {state.root && <><dt>Thesis folder</dt><dd>{state.root}</dd></>}
              {state.kind === "open" && state.code && <><dt>App checkout</dt><dd>{state.code.root}{state.code.branch && ` (${state.code.branch})`}</dd></>}
              {state.kind === "open" && state.next && <><dt>Folder for next launch</dt><dd>{state.next}</dd></>}
            </dl>
            {state.canChoose ? (
              <form onSubmit={choose} className="grid gap-2">
                <label htmlFor={input} className="font-medium">Thesis folder path</label>
                <Input id={input} value={root} required disabled={submission?.kind === "saving"}
                  spellCheck={false} autoComplete="off" onChange={(event) => { setRoot(event.target.value); setSubmission(null); }} />
                <p className="text-muted-foreground">Enter the full path to the folder containing <code>thesis/main.tex</code>.</p>
                <Button className="justify-self-end" type="submit" disabled={!root || submission?.kind === "saving"}>
                  {state.kind === "open" ? "Save for next launch" : "Save workspace"}
                </Button>
              </form>
            ) : state.kind === "open" && <p className="text-muted-foreground"><code>MANUSCRIPT_ROOT</code> sets the active folder for this launch.</p>}
          </>
        )}
        {submission?.kind === "saved" && <p role="status">{submission.message}</p>}
        {submission?.kind === "failed" && <p role="alert" className="flex items-start gap-2 text-sm text-foreground"><AlertCircleIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" /><span>{submission.message}</span></p>}
      </DialogContent>
    </Dialog>
  );
}
