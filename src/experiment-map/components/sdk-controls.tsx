import { Button } from '@ui-sdk/react/button'
import { Input } from '@ui-sdk/react/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectItemIndicator, SelectTrigger } from '@ui-sdk/react/select'
import { Tabs, TabsList, TabsTab } from '@ui-sdk/react/tabs'
import { Toggle, ToggleGroup } from '@ui-sdk/react/toggle'
import { cva, type VariantProps } from 'class-variance-authority'
import { CheckIcon, ChevronDownIcon } from 'lucide-react'
import type { ComponentProps, ReactNode } from 'react'

import { Badge } from '@/components/ui/badge'
import { buttonVariants } from '@/components/ui/button'
import { inputClassName } from '@/components/ui/input'
import { cn } from '@/lib/utils'

export function SdkButton({ variant, size, className, ...props }: ComponentProps<typeof Button> & VariantProps<typeof buttonVariants>) {
  return <Button className={cn(buttonVariants({ variant, size }), className)} {...props} />
}

export function SdkInput({ className, ...props }: ComponentProps<typeof Input>) {
  return <Input className={cn(inputClassName, className)} {...props} />
}

export function ViewTabs({ className, ...props }: ComponentProps<typeof Tabs>) {
  return <Tabs className={cn('group/tabs flex gap-2 data-horizontal:flex-col', className)} {...props} />
}

export function ViewTabList({ className, ...props }: ComponentProps<typeof TabsList>) {
  return (
    <TabsList
      className={cn('group/tabs-list inline-flex w-fit items-center justify-center rounded-lg bg-muted p-[3px] text-muted-foreground group-data-horizontal/tabs:h-8', className)}
      {...props}
    />
  )
}

export function ViewTab({ className, ...props }: ComponentProps<typeof TabsTab>) {
  return (
    <TabsTab
      className={cn(
        'relative inline-flex h-[calc(100%-1px)] flex-1 items-center justify-center gap-1.5 rounded-md border border-transparent px-1.5 py-0.5 text-sm font-medium whitespace-nowrap text-foreground/60 transition-[color,background-color,border-color,box-shadow] hover:text-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-1 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 dark:text-muted-foreground dark:hover:text-foreground data-[selected]:bg-background data-[selected]:text-foreground data-[selected]:shadow-sm dark:data-[selected]:border-input dark:data-[selected]:bg-input/30 dark:data-[selected]:text-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*=size-])]:size-4',
        className,
      )}
      {...props}
    />
  )
}

const toggleVariants = cva(
  "group/toggle inline-flex shrink-0 items-center justify-center gap-1 rounded-lg border border-input bg-transparent text-sm font-medium whitespace-nowrap transition-[color,background-color,border-color,box-shadow] outline-none hover:bg-muted hover:text-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:z-10 disabled:pointer-events-none disabled:opacity-50 aria-pressed:bg-muted [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      size: {
        default: 'h-8 min-w-8 px-2.5',
        sm: "h-7 min-w-7 rounded-[min(var(--radius-md),12px)] px-2.5 text-[0.8rem] [&_svg:not([class*='size-'])]:size-3.5",
      },
    },
    defaultVariants: { size: 'default' },
  },
)

export function ChipToggle({ size, className, ...props }: ComponentProps<typeof Toggle> & VariantProps<typeof toggleVariants>) {
  return <Toggle className={cn(toggleVariants({ size }), className)} {...props} />
}

export function ChipGroup({ className, ...props }: ComponentProps<typeof ToggleGroup>) {
  return <ToggleGroup className={cn('flex w-fit flex-row items-center gap-2 rounded-lg', className)} {...props} />
}

export function JoinedChipGroup({ className, ...props }: ComponentProps<typeof ToggleGroup>) {
  return (
    <ToggleGroup
      className={cn('flex w-fit flex-row items-center rounded-lg *:rounded-none *:px-2 *:not-first:border-l-0 *:first:rounded-l-lg *:last:rounded-r-lg', className)}
      {...props}
    />
  )
}

export function ListFilter({ label, icon, options, value, onValueChange }: { label: string; icon: ReactNode; options: string[]; value: string[]; onValueChange: (value: string[]) => void }) {
  return (
    <Select multiple items={options} value={value} onValueChange={onValueChange}>
      <SelectTrigger aria-label={label} title={label} className={cn(buttonVariants({ variant: 'outline' }), 'shrink-0 @max-3xl:px-2')}>
        <span className="@[90rem]:hidden">{icon}</span>
        <span className="@max-[90rem]:hidden">{label}</span>
        {value.length > 0 && (
          <Badge variant="secondary" className="tabular">
            {value.length}
          </Badge>
        )}
        <ChevronDownIcon className="@max-3xl:hidden" />
      </SelectTrigger>
      <SelectContent
        align="start"
        className="z-50 max-h-96 w-64 min-w-32 origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-none transition-[opacity,scale] duration-100 data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0 motion-reduce:transition-none"
      >
        <SelectGroup>
          {options.map((o) => (
            <SelectItem
              key={o}
              value={o}
              className="relative flex cursor-default items-center gap-1.5 rounded-md py-1 pr-8 pl-1.5 text-sm outline-hidden select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50"
            >
              {o}
              <SelectItemIndicator className="pointer-events-none absolute right-2 flex items-center justify-center">
                <CheckIcon className="size-4" />
              </SelectItemIndicator>
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  )
}
