import { cn } from "@/lib/utils"
import { Loader2Icon } from "lucide-react"

function Spinner({ className, ...props }: React.ComponentProps<"svg">) {
  return (
    <Loader2Icon
      width={16}
      height={16}
      data-slot="spinner"
      role="status"
      aria-label="Loading"
      className={cn("animate-spin motion-reduce:animate-none", className)}
      {...props}
    />
  )
}

export { Spinner }
