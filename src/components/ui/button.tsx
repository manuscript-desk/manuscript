import { Button as ButtonPrimitive } from "@base-ui/react/button"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/lib/utils"

const buttonVariants = cva(
  "group/button inline-flex shrink-0 items-center justify-center rounded-[var(--e2-radius-control)] border border-transparent bg-clip-padding text-sm font-medium whitespace-nowrap transition-[transform,scale,background-color,border-color,color] duration-150 ease-[var(--ease-out)] outline-none select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--e2-primary)] active:not-aria-[haspopup]:scale-[0.97] disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-[var(--e2-del-ink)] [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default:
          "border-[var(--e2-primary)] bg-[var(--e2-primary)] text-[var(--e2-on-primary)] hover:border-[var(--e2-primary-hover)] hover:bg-[var(--e2-primary-hover)]",
        outline:
          "border-[var(--e2-border-control)] bg-[var(--e2-surface-raised)] text-[var(--e2-ink)] hover:border-[var(--e2-ink)] hover:bg-[var(--e2-surface)] aria-expanded:bg-[var(--e2-surface)]",
        secondary:
          "border-[var(--e2-border-control)] bg-[var(--e2-surface)] text-[var(--e2-ink)] hover:border-[var(--e2-primary)] hover:bg-[var(--e2-primary-wash)] aria-expanded:bg-[var(--e2-primary-wash)]",
        ghost:
          "border-transparent text-[var(--e2-ink-secondary)] hover:bg-[var(--e2-surface)] hover:text-[var(--e2-ink)] aria-expanded:bg-[var(--e2-surface)] aria-expanded:text-[var(--e2-ink)]",
        destructive:
          "border-[var(--e2-del-ink)] bg-[var(--e2-del-bg)] text-[var(--e2-del-ink)] hover:bg-[var(--e2-del-ink)] hover:text-[var(--e2-page)]",
        link: "border-transparent text-[var(--e2-primary)] underline-offset-4 hover:underline",
      },
      size: {
        default:
          "h-8 gap-1.5 px-3 has-data-[icon=inline-end]:pr-2.5 has-data-[icon=inline-start]:pl-2.5",
        xs: "h-6 gap-1 rounded-[var(--e2-radius-control)] px-2 text-xs has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-7 gap-1.5 rounded-[var(--e2-radius-control)] px-2.5 text-[0.8125rem] has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2 [&_svg:not([class*='size-'])]:size-3.5",
        lg: "h-9 gap-1.5 px-3.5 has-data-[icon=inline-end]:pr-3 has-data-[icon=inline-start]:pl-3",
        icon: "size-8",
        "icon-xs":
          "size-6 rounded-[var(--e2-radius-control)] [&_svg:not([class*='size-'])]:size-3",
        "icon-sm": "size-7 rounded-[var(--e2-radius-control)]",
        "icon-lg": "size-9",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

function Button({
  className,
  variant = "default",
  size = "default",
  ...props
}: ButtonPrimitive.Props & VariantProps<typeof buttonVariants>) {
  return (
    <ButtonPrimitive
      data-slot="button"
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  )
}

export { Button, buttonVariants }
