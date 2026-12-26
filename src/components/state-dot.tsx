import { cn } from "@/lib/utils";
import { stateLabel, type SectionState } from "@/lib/state";

const tone: Record<SectionState, string> = {
  empty: "border border-muted-foreground/50 bg-transparent",
  planned: "bg-muted-foreground/45",
  drafting: "bg-chart-3",
  written: "bg-chart-2",
};

export function StateDot({ state, className }: { state: SectionState; className?: string }) {
  return (
    <span
      aria-hidden
      title={stateLabel[state]}
      className={cn("inline-block size-1.5 shrink-0 rounded-full", tone[state], className)}
    />
  );
}

export function StateLabel({ state }: { state: SectionState }) {
  return (
    <span className="inline-flex items-center gap-2 text-sm text-muted-foreground">
      <StateDot state={state} />
      {stateLabel[state]}
    </span>
  );
}
