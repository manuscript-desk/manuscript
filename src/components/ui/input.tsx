import * as React from "react"
import { Input as InputPrimitive } from "@base-ui/react/input"
import { cn } from "@/lib/utils"

const inputClassName =
  "h-8 w-full min-w-0 rounded-[var(--e2-radius-control)] border border-[var(--e2-border-control)] bg-[var(--e2-surface-raised)] px-2.5 py-1 text-base text-[var(--e2-ink)] transition-[border-color,background-color,color] duration-150 ease-[var(--ease-out)] outline-none file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-[var(--e2-ink)] placeholder:text-[var(--e2-ink-muted)] focus-visible:border-[var(--e2-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--e2-primary)] disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-[var(--e2-surface)] disabled:opacity-60 aria-invalid:border-[var(--e2-del-ink)] md:text-sm"

function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <InputPrimitive
      type={type}
      data-slot="input"
      className={cn(inputClassName, className)}
      {...props}
    />
  )
}

export { Input, inputClassName }
