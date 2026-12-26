"use client"

import {
  Switch as SwitchPrimitive,
  SwitchThumb as SwitchThumbPrimitive,
} from "@ui-sdk/react/switch"
import type * as React from "react"
import { cn } from "@/lib/utils"

const SWITCH_SIZE_CLASS = {
  default: "h-[18.4px] w-[32px]",
  sm: "h-[14px] w-[24px]",
} as const

const SWITCH_TRACK_CLASS =
  "inline-flex shrink-0 items-center rounded-[var(--e2-radius-control)] border border-[var(--e2-border-control)] data-unchecked:bg-[var(--e2-surface)]"

function Switch({
  className,
  size = "default",
  ...props
}: React.ComponentProps<typeof SwitchPrimitive> & {
  size?: "sm" | "default"
}) {
  return (
    <SwitchPrimitive
      data-size={size}
      className={cn(
        SWITCH_TRACK_CLASS,
        SWITCH_SIZE_CLASS[size],
        "peer group/switch relative transition-[background-color,border-color] duration-150 ease-[var(--ease-out)] outline-none after:absolute after:-inset-x-3 after:-inset-y-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--e2-primary)] aria-invalid:border-[var(--e2-del-ink)] data-checked:border-[var(--e2-primary)] data-checked:bg-[var(--e2-primary)] data-disabled:cursor-not-allowed data-disabled:opacity-50",
        className
      )}
      {...props}
    >
      <SwitchThumbPrimitive
        className="pointer-events-none block rounded-[1px] ring-0 transition-transform duration-150 ease-[var(--ease-out)] group-data-[size=default]/switch:size-3.5 group-data-[size=sm]/switch:size-2.5 group-data-[size=default]/switch:data-checked:translate-x-[14px] group-data-[size=sm]/switch:data-checked:translate-x-[11px] data-checked:bg-[var(--e2-on-primary)] group-data-[size=default]/switch:data-unchecked:translate-x-[1px] group-data-[size=sm]/switch:data-unchecked:translate-x-[1px] data-unchecked:bg-[var(--e2-ink)]"
      />
    </SwitchPrimitive>
  )
}

export { SWITCH_SIZE_CLASS, SWITCH_TRACK_CLASS, Switch }
