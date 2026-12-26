"use client";

import { useRef, useState, startTransition, type KeyboardEvent } from "react";
import { useRouter } from "next/navigation";
import { AlertCircleIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import {
  SUBTITLE_MAX,
  TITLE_MAX,
  type TitleEdit,
  type TitleField,
  type TitleResult,
  type TitleView,
} from "@/lib/title/types";

interface Failure {
  message: string;
  field?: TitleField;
}

const SAVE_FAILED = "Could not save the title. Try again.";
const flat = (text: string) => text.replace(/[\r\n]+/g, " ");

async function post<T>(url: string, body: unknown): Promise<T | null> {
  try {
    const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return response.ok ? ((await response.json()) as T) : null;
  } catch {
    return null;
  }
}

function describe(result: Exclude<TitleResult, { status: "saved" | "unchanged" }>): Failure {
  if (result.status === "held") return { message: "Another save is in progress. Save the title when it ends." };
  if (result.status === "moved") return { message: "thesis/metadata.tex changed while saving, or is missing. Try again." };
  return { message: result.message, field: result.field };
}

export function EditTitle({ title, subtitle }: { title: TitleView | null; subtitle: TitleView | null }) {
  const router = useRouter();
  const seed = { title: title?.text ?? "", subtitle: subtitle?.text ?? "" };
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(seed);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const titleField = useRef<HTMLTextAreaElement>(null);
  const subtitleField = useRef<HTMLTextAreaElement>(null);
  const selectFirst = useRef(false);

  const trimmed = { title: draft.title.trim(), subtitle: draft.subtitle.trim() };
  const changed: TitleEdit = {};
  if (trimmed.title !== seed.title) changed.title = trimmed.title;
  if (trimmed.subtitle !== seed.subtitle) changed.subtitle = trimmed.subtitle;
  const canSave = !saving && trimmed.title !== "" && Object.keys(changed).length > 0;

  function begin() {
    setDraft(seed);
    setFailure(null);
    setSaving(false);
    selectFirst.current = true;
    setOpen(true);
  }

  function close() {
    setSaving(false);
    setOpen(false);
  }

  async function save() {
    if (!canSave) return;
    setSaving(true);
    setFailure(null);
    const result = await post<TitleResult>("/api/title", changed);
    if (result === null) {
      setSaving(false);
      setFailure({ message: SAVE_FAILED });
      return;
    }
    if (result.status === "saved" || result.status === "unchanged") {
      if (result.status === "saved") toast.success("Title saved.");
      setOpen(false);
      setSaving(false);
      startTransition(() => router.refresh());
      return;
    }
    setSaving(false);
    setFailure(describe(result));
  }

  function edit(field: TitleField, value: string) {
    setDraft((before) => ({ ...before, [field]: flat(value) }));
    setFailure((before) => (before?.field === field ? null : before));
  }

  function enter(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    void save();
  }

  const invalid = (field: TitleField) => failure?.field === field;

  return (
    <>
      <Button ref={trigger} variant="outline" size="sm" onClick={begin}>
        Edit title
      </Button>
      <Dialog open={open} onOpenChange={(next) => { if (next) setOpen(true); else if (!saving) close(); }}>
        <DialogContent className="sm:max-w-xl" finalFocus={trigger} initialFocus={titleField} showCloseButton={!saving}>
          <DialogHeader>
            <DialogTitle>Thesis title</DialogTitle>
            <DialogDescription>Save writes to thesis/metadata.tex. The title page and the PDF use it.</DialogDescription>
          </DialogHeader>
          <form className="grid gap-4" onSubmit={(event) => { event.preventDefault(); void save(); }}>
            <label className="grid gap-1.5">
              Title
              <Textarea
                ref={titleField}
                aria-label="Title"
                rows={1}
                className="min-h-8"
                maxLength={TITLE_MAX}
                value={draft.title}
                aria-invalid={invalid("title")}
                onFocus={(event) => { if (selectFirst.current) { selectFirst.current = false; event.currentTarget.select(); } }}
                onChange={(event) => edit("title", event.target.value)}
                onKeyDown={enter}
              />
              {title?.markup && <span className="text-xs text-muted-foreground">This holds LaTeX markup. If you change it here, it is saved as plain text.</span>}
            </label>
            <label className="grid gap-1.5">
              Subtitle
              <Textarea
                ref={subtitleField}
                aria-label="Subtitle"
                rows={1}
                className="min-h-8"
                maxLength={SUBTITLE_MAX}
                value={draft.subtitle}
                aria-invalid={invalid("subtitle")}
                onChange={(event) => edit("subtitle", event.target.value)}
                onKeyDown={enter}
              />
              <span className="text-xs text-muted-foreground">Optional.</span>
              {subtitle?.markup && <span className="text-xs text-muted-foreground">This holds LaTeX markup. If you change it here, it is saved as plain text.</span>}
            </label>
            {failure && (
              <p role="alert" className="flex items-start gap-2">
                <AlertCircleIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
                {failure.message}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" disabled={saving} onClick={close}>
                Cancel
              </Button>
              <Button type="submit" disabled={!canSave} focusableWhenDisabled={saving} aria-busy={saving}>
                <span className="inline-grid place-items-center">
                  <span className={cn("col-start-1 row-start-1", saving && "opacity-0")}>Save</span>
                  {saving && <Spinner aria-hidden className="col-start-1 row-start-1" />}
                </span>
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
