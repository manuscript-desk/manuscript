"use client";

import { MoonIcon, SunIcon } from "lucide-react";
import { useTheme } from "next-themes";
import { useSyncExternalStore } from "react";

import { SWITCH_SIZE_CLASS, SWITCH_TRACK_CLASS, Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";

const subscribe = () => () => undefined;

export function ThemeToggle() {
  const { resolvedTheme, setTheme } = useTheme();
  const mounted = useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
  const dark = mounted && resolvedTheme === "dark";

  return (
    <div data-agent-hidden className="flex shrink-0 items-center gap-2">
      <SunIcon
        aria-hidden="true"
        className={cn("size-3.5 shrink-0 transition-colors", mounted && !dark ? "text-foreground" : "text-muted-foreground")}
      />
      {mounted ? (
        <Switch
          aria-label="Dark theme"
          checked={dark}
          onCheckedChange={(checked) => setTheme(checked ? "dark" : "light")}
        />
      ) : (
        <span aria-hidden="true" data-unchecked="" className={cn(SWITCH_TRACK_CLASS, SWITCH_SIZE_CLASS.default)} />
      )}
      <MoonIcon
        aria-hidden="true"
        className={cn("size-3.5 shrink-0 transition-colors", dark ? "text-foreground" : "text-muted-foreground")}
      />
    </div>
  );
}
