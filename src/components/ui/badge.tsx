import { mergeProps } from "@base-ui/react/merge-props"
import { useRender } from "@base-ui/react/use-render"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/lib/utils"

const badgeVariants = cva(
  "group/badge inline-flex h-5 w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-[var(--e2-radius-control)] border border-transparent px-1.5 py-0.5 text-[11px] font-medium whitespace-nowrap transition-[background-color,border-color,color] duration-150 ease-[var(--ease-out)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--e2-primary)] has-data-[icon=inline-end]:pr-1 has-data-[icon=inline-start]:pl-1 aria-invalid:border-[var(--e2-del-ink)] [&>svg]:pointer-events-none [&>svg]:size-3!",
  {
    variants: {
      variant: {
        default:
          "border-[var(--e2-primary)] bg-[var(--e2-primary)] text-[var(--e2-on-primary)]",
        secondary:
          "border-[var(--e2-hairline)] bg-[var(--e2-surface)] text-[var(--e2-ink-secondary)]",
        destructive:
          "border-[var(--e2-del-ink)] bg-[var(--e2-del-bg)] text-[var(--e2-del-ink)]",
        outline:
          "border-[var(--e2-border-control)] bg-[var(--e2-surface-raised)] text-[var(--e2-ink-secondary)]",
        ghost:
          "border-transparent text-[var(--e2-ink-secondary)] hover:bg-[var(--e2-surface)]",
        link: "border-transparent text-[var(--e2-primary)] underline-offset-4 hover:underline",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

function Badge({
  className,
  variant = "default",
  render,
  ...props
}: useRender.ComponentProps<"span"> & VariantProps<typeof badgeVariants>) {
  return useRender({
    defaultTagName: "span",
    props: mergeProps<"span">(
      {
        className: cn(badgeVariants({ variant }), className),
      },
      props
    ),
    render,
    state: {
      slot: "badge",
      variant,
    },
  })
}

export { Badge, badgeVariants }
