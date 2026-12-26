"use client"

import { Toggle as TogglePrimitive } from "@ui-sdk/react/toggle"
import type * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/lib/utils"

const toggleVariants = cva(
  "group/toggle inline-flex items-center justify-center gap-1 rounded-[var(--e2-radius-control)] text-sm font-medium whitespace-nowrap text-[var(--e2-ink-secondary)] transition-[color,background-color,border-color] duration-150 ease-[var(--ease-out)] outline-none hover:bg-[var(--e2-surface)] hover:text-[var(--e2-ink)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--e2-primary)] disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-[var(--e2-del-ink)] aria-pressed:border-[var(--e2-primary)] aria-pressed:bg-[var(--e2-primary-wash)] aria-pressed:text-[var(--e2-primary)] [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "border border-transparent bg-transparent",
        outline:
          "border border-[var(--e2-border-control)] bg-[var(--e2-surface-raised)] hover:bg-[var(--e2-surface)]",
      },
      size: {
        default:
          "h-8 min-w-8 px-2.5 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2",
        sm: "h-7 min-w-7 rounded-[var(--e2-radius-control)] px-2.5 text-xs has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3.5",
        lg: "h-9 min-w-9 px-2.5 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

function Toggle({
  className,
  variant = "default",
  size = "default",
  ...props
}: React.ComponentProps<typeof TogglePrimitive> & VariantProps<typeof toggleVariants>) {
  return (
    <TogglePrimitive
      className={cn(toggleVariants({ variant, size, className }))}
      {...props}
    />
  )
}

export { Toggle, toggleVariants }
