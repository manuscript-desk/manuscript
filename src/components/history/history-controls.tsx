"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { HistoryDialog } from "./history-dialog";
import { saveCopy } from "./client";

export function HistoryControls({ activePath, blocked }: { activePath?: string; blocked?: boolean }) {
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    try { await saveCopy(); toast.success("Copy saved."); }
    catch (error) { toast.error(error instanceof Error ? error.message : "The copy could not be saved."); }
    finally { setSaving(false); }
  };
  return <>
    <Button type="button" variant="outline" size="xs" disabled={saving || blocked}
      title={blocked ? "Wait for LaTeX edits to finish saving." : undefined} onClick={() => { void save(); }}>{saving ? "Saving…" : "Save copy"}</Button>
    <HistoryDialog activePath={activePath} blocked={blocked} trigger={<Button type="button" variant="outline" size="xs">History</Button>} />
  </>;
}
