import { FileWarningIcon } from "lucide-react";

import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";

export function NoThesis({ root, error }: { root: string; error: string }) {
  return (
    <Empty className="min-h-[60vh]">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <FileWarningIcon />
        </EmptyMedia>
        <EmptyTitle>No thesis found</EmptyTitle>
        <EmptyDescription>
          {root && <>Manuscript could not open <code className="font-mono text-xs break-all">{root}/thesis/main.tex</code>. </>}
          Open Workspace in the sidebar to check the folder Manuscript is using.
        </EmptyDescription>
        <p className="mt-2 font-mono text-xs text-muted-foreground break-all">{error}</p>
      </EmptyHeader>
    </Empty>
  );
}
