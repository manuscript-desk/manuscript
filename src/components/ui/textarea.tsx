import * as React from "react"
import { cn } from "@/lib/utils"

function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "flex field-sizing-content min-h-16 w-full rounded-[var(--e2-radius-control)] border border-[var(--e2-border-control)] bg-[var(--e2-surface-raised)] px-2.5 py-2 text-base text-[var(--e2-ink)] transition-[border-color,background-color,color] duration-150 ease-[var(--ease-out)] outline-none placeholder:text-[var(--e2-ink-muted)] focus-visible:border-[var(--e2-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--e2-primary)] disabled:cursor-not-allowed disabled:bg-[var(--e2-surface)] disabled:opacity-60 aria-invalid:border-[var(--e2-del-ink)] md:text-sm",
        className
      )}
      {...props}
    />
  )
}

export { Textarea }
