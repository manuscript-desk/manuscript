// @vitest-environment jsdom
import "@/test/dom";

import fs from "node:fs";
import path from "node:path";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const themeState = vi.hoisted(() => ({
  theme: "system" as string | undefined,
  resolvedTheme: "dark" as string | undefined,
}));

const sonnerPropsSpy = vi.hoisted(() => vi.fn());

vi.mock("next-themes", () => ({
  useTheme: () => themeState,
}));

vi.mock("sonner", () => ({
  Toaster: (props: Record<string, unknown>) => {
    sonnerPropsSpy(props);
    return <div data-testid="sonner-mock" data-theme={String(props.theme ?? "")} />;
  },
}));

import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "./alert-dialog";
import { Button } from "./button";
import { CommandDialog } from "./command";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "./dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
} from "./dropdown-menu";
import { HoverCard, HoverCardContent } from "./hover-card";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "./message-scroller";
import { Popover, PopoverContent } from "./popover";
import { Progress } from "./progress";
import { Select, SelectContent, SelectGroup, SelectItem } from "./select";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "./sheet";
import { Skeleton } from "./skeleton";
import { Toaster } from "./sonner";
import { Spinner } from "./spinner";
import { Tabs, TabsList, TabsTrigger } from "./tabs";
import { Toggle } from "./toggle";
import { Tooltip, TooltipContent, TooltipProvider } from "./tooltip";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "./trace";

const globalsCss = fs.readFileSync(
  path.resolve(process.cwd(), "src/app/globals.css"),
  "utf8",
);

describe("globals.css design and motion tokens", () => {
  it("defines Emil easing tokens, color-scheme, and locked E2 Daylight & Evening Study tokens", () => {
    expect(globalsCss).toContain("--ease-out: cubic-bezier(0.23, 1, 0.32, 1);");
    expect(globalsCss).toContain("--ease-in-out: cubic-bezier(0.77, 0, 0.175, 1);");
    expect(globalsCss).toContain("--ease-drawer: cubic-bezier(0.32, 0.72, 0, 1);");
    expect(globalsCss).toContain("color-scheme: light;");
    expect(globalsCss).toContain("color-scheme: dark;");
    expect(globalsCss).toContain("--e2-light-page: #FCFBF9;");
    expect(globalsCss).toContain("--e2-light-primary: #2447E8;");
    expect(globalsCss).toContain("--e2-light-on-primary: #FFFFFF;");
    expect(globalsCss).toContain("--e2-dark-page: #10141E;");
    expect(globalsCss).toContain("--e2-dark-primary: #8EB0FF;");
    expect(globalsCss).toContain("--e2-dark-on-primary: #10141E;");
    expect(globalsCss).toContain("--e2-radius-surface: 0px;");
    expect(globalsCss).toContain("--e2-radius-control: 2px;");
    expect(globalsCss).toContain("text-decoration-thickness: 1px;");
    expect(globalsCss).toContain("overflow-wrap: anywhere;");
    expect(globalsCss).toContain("@media (prefers-reduced-motion: reduce)");
  });

  it("forces zero transition and animation duration on overlays, popups and traces under reduced motion", () => {
    const reducedBlock = globalsCss.slice(globalsCss.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(reducedBlock).toContain("transition-duration: 0s !important;");
    expect(reducedBlock).toContain("animation-duration: 0s !important;");
    for (const slot of [
      "dialog-overlay",
      "dialog-content",
      "alert-dialog-overlay",
      "alert-dialog-content",
      "sheet-overlay",
      "sheet-content",
      "popover-content",
      "dropdown-menu-content",
      "dropdown-menu-sub-content",
      "hover-card-content",
      "select-content",
      "tooltip-content",
      "trace-collapsible-content",
      "trace-icon",
    ]) {
      expect(reducedBlock).toContain(`[data-slot="${slot}"]`);
    }
  });
});

describe("Interruptible overlays and instant command palette", () => {
  it("uses interruptible transitions and non-blocking overlay exit on Dialog", () => {
    render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>Settings</DialogTitle>
          <DialogDescription>Dialog body</DialogDescription>
        </DialogContent>
      </Dialog>,
    );

    const overlay = document.querySelector('[data-slot="dialog-overlay"]');
    const content = document.querySelector('[data-slot="dialog-content"]');
    expect(overlay).toBeTruthy();
    expect(content).toBeTruthy();
    expect(overlay?.className).toContain("data-ending-style:pointer-events-none");
    expect(overlay?.className).toContain("data-starting-style:opacity-0");
    expect(overlay?.className).toContain("data-ending-style:opacity-0");
    expect(overlay?.className).not.toContain("animate-in");
    expect(content?.className).toContain("overscroll-contain");
    expect(content?.className).toContain("max-h-[calc(100svh-2rem)]");
    expect(content?.className).toContain("overflow-y-auto");
    expect(content?.className).toContain("ease-[var(--ease-out)]");
    expect(content?.className).toContain("data-starting-style:scale-95");
    expect(content?.className).toContain("data-ending-style:duration-120");
    expect(content?.className).not.toContain("animate-in");
  });

  it("opens CommandDialog instantaneously with zero animation", () => {
    render(
      <CommandDialog open>
        <div>Command items</div>
      </CommandDialog>,
    );

    const overlay = document.querySelector('[data-slot="dialog-overlay"]');
    const content = document.querySelector('[data-slot="dialog-content"]');
    expect(overlay?.hasAttribute("data-instant")).toBe(true);
    expect(overlay?.className).toContain("transition-none");
    expect(overlay?.className).toContain("duration-0");
    expect(overlay?.className).toContain("data-ending-style:pointer-events-none");
    expect(content?.hasAttribute("data-instant")).toBe(true);
    expect(content?.className).toContain("transition-none");
    expect(content?.className).toContain("duration-0");
    expect(content?.className).not.toContain("data-starting-style:scale-95");
  });

  it("uses interruptible transitions on AlertDialog and Sheet with drawer easing", () => {
    const { unmount } = render(
      <AlertDialog open>
        <AlertDialogContent>
          <AlertDialogTitle>Confirm</AlertDialogTitle>
          <AlertDialogDescription>Proceed?</AlertDialogDescription>
        </AlertDialogContent>
      </AlertDialog>,
    );

    const alertOverlay = document.querySelector('[data-slot="alert-dialog-overlay"]');
    const alertContent = document.querySelector('[data-slot="alert-dialog-content"]');
    expect(alertOverlay?.className).toContain("data-ending-style:pointer-events-none");
    expect(alertContent?.className).toContain("overscroll-contain");
    expect(alertContent?.className).toContain("data-starting-style:scale-95");
    expect(alertContent?.className).not.toContain("animate-in");
    unmount();

    render(
      <Sheet open>
        <SheetContent>
          <SheetTitle>Panel</SheetTitle>
          <SheetDescription>Details</SheetDescription>
        </SheetContent>
      </Sheet>,
    );

    const sheetOverlay = document.querySelector('[data-slot="sheet-overlay"]');
    const sheetContent = document.querySelector('[data-slot="sheet-content"]');
    expect(sheetOverlay?.className).toContain("data-ending-style:pointer-events-none");
    expect(sheetContent?.className).toContain("duration-250");
    expect(sheetContent?.className).toContain("ease-[var(--ease-drawer)]");
    expect(sheetContent?.className).toContain("data-ending-style:duration-200");
    expect(sheetContent?.className).toContain("overscroll-contain");
  });

  it("uses origin-aware interruptible transitions on Popover, DropdownMenu, HoverCard, Select, and Tooltip", () => {
    const { unmount } = render(
      <>
        <Popover open>
          <PopoverContent>Popover body</PopoverContent>
        </Popover>
        <DropdownMenu open>
          <DropdownMenuContent>
            <DropdownMenuGroup>
              <DropdownMenuItem>Action</DropdownMenuItem>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <HoverCard open>
          <HoverCardContent>Preview</HoverCardContent>
        </HoverCard>
        <Select open defaultValue="a">
          <SelectContent alignItemWithTrigger={false}>
            <SelectGroup>
              <SelectItem value="a">Option A</SelectItem>
            </SelectGroup>
          </SelectContent>
        </Select>
        <TooltipProvider>
          <Tooltip open>
            <TooltipContent>Hint</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </>,
    );

    for (const slot of [
      "popover-content",
      "dropdown-menu-content",
      "hover-card-content",
      "select-content",
      "tooltip-content",
    ]) {
      const el = document.querySelector(`[data-slot="${slot}"]`);
      expect(el, slot).toBeTruthy();
      expect(el?.className, slot).toContain("origin-(--transform-origin)");
      expect(el?.className, slot).toContain("data-starting-style:opacity-0");
      expect(el?.className, slot).toContain("data-ending-style:opacity-0");
      expect(el?.className, slot).toContain("ease-[var(--ease-out)]");
      expect(el?.className, slot).not.toContain("animate-in");
      expect(el?.className, slot).not.toContain("animate-out");
    }

    const tooltip = document.querySelector('[data-slot="tooltip-content"]');
    expect(tooltip?.className).toContain("data-instant:duration-0");
    expect(tooltip?.className).toContain("data-instant:transition-none");
    unmount();
  });
});

describe("Core primitives, MessageScroller, Sonner, Spinner, Skeleton, and Trace", () => {
  it("uses a fast ease-out exit on MessageScrollerButton", () => {
    render(
      <MessageScrollerProvider>
        <MessageScroller>
          <MessageScrollerViewport>
            <MessageScrollerContent>Hello</MessageScrollerContent>
          </MessageScrollerViewport>
          <MessageScrollerButton />
        </MessageScroller>
      </MessageScrollerProvider>,
    );

    const button = document.querySelector('[data-slot="message-scroller-button"]');
    expect(button?.className).toContain("data-[active=false]:duration-150");
    expect(button?.className).toContain("data-[active=false]:ease-[var(--ease-out)]");
    expect(button?.className).not.toContain("duration-400");
    expect(button?.className).not.toContain("cubic-bezier(0.7,0,0.84,0)");
  });

  it("uses explicit property transitions and tactile press scale on Button, Tabs, Toggle, and Progress", () => {
    render(
      <>
        <Button>Save</Button>
        <Tabs defaultValue="a">
          <TabsList>
            <TabsTrigger value="a">Tab A</TabsTrigger>
          </TabsList>
        </Tabs>
        <Toggle>Bold</Toggle>
        <Progress value={50} />
      </>,
    );

    const button = screen.getByRole("button", { name: "Save" });
    expect(button.className).not.toContain("transition-all");
    expect(button.className).toContain("active:not-aria-[haspopup]:scale-[0.97]");
    expect(button.className).toContain("ease-[var(--ease-out)]");

    const tab = screen.getByRole("tab", { name: "Tab A" });
    expect(tab.className).not.toContain("transition-all");

    const toggle = screen.getByRole("button", { name: "Bold" });
    expect(toggle.className).not.toContain("transition-all");

    const indicator = document.querySelector('[data-slot="progress-indicator"]');
    expect(indicator?.className).not.toContain("transition-all");
  });

  it("honours reduced motion on Spinner and Skeleton and lets Button size Spinner icons", () => {
    render(
      <>
        <Button size="xs">
          <Spinner />
          Keep
        </Button>
        <Spinner className="size-3" data-testid="custom-spinner" />
        <Skeleton data-testid="skeleton" />
      </>,
    );

    const buttonSpinner = screen.getByRole("button", { name: /Keep/ }).querySelector('[data-slot="spinner"]');
    expect(buttonSpinner?.getAttribute("class")).toContain("motion-reduce:animate-none");
    expect(buttonSpinner?.getAttribute("class")).not.toContain("size-");
    expect(buttonSpinner?.getAttribute("width")).toBe("16");

    const customSpinner = screen.getByTestId("custom-spinner");
    expect(customSpinner.getAttribute("class")).toContain("size-3");

    const skeleton = screen.getByTestId("skeleton");
    expect(skeleton.className).toContain("motion-reduce:animate-none");
  });

  it("keeps Trace error text plain while colouring only TraceIcon and easing collapsible transitions", () => {
    render(
      <Trace>
        <TraceCollapsible defaultOpen>
          <TraceCollapsibleTrigger>
            <TraceLine status="error">
              <TraceIcon>!</TraceIcon>
              <TraceTitle>Check failed</TraceTitle>
            </TraceLine>
          </TraceCollapsibleTrigger>
          <TraceCollapsibleContent>Details</TraceCollapsibleContent>
        </TraceCollapsible>
      </Trace>,
    );

    const line = document.querySelector('[data-slot="trace-line"]');
    expect(line?.className).toContain("data-[status=error]:*:data-[slot=trace-icon]:text-destructive");
    expect(line?.className).not.toContain("data-[status=error]:text-destructive");

    const trigger = document.querySelector('[data-slot="trace-collapsible-trigger"]');
    expect(trigger?.className).not.toContain("has-[[data-status=error]]:text-destructive");

    const chevron = trigger?.querySelector(':scope > [data-slot="trace-icon"]');
    expect(chevron?.className).toContain("ease-[var(--ease-out)]");
    expect(chevron?.className).toContain("motion-reduce:transition-none");

    const content = document.querySelector('[data-slot="trace-collapsible-content"]');
    expect(content?.className).toContain("ease-[var(--ease-out)]");
    expect(content?.className).toContain("motion-reduce:transition-none");
  });

  it("passes resolvedTheme and semantic DESIGN.md icon colours to Sonner without dead cn-toast", () => {
    sonnerPropsSpy.mockClear();
    themeState.theme = "system";
    themeState.resolvedTheme = "dark";
    render(<Toaster />);

    expect(sonnerPropsSpy).toHaveBeenCalledTimes(1);
    const props = sonnerPropsSpy.mock.calls[0][0] as {
      theme: string;
      icons: Record<string, { props: { className?: string } }>;
      toastOptions?: { classNames?: Record<string, string> };
    };
    expect(props.theme).toBe("dark");
    expect(props.icons.success.props.className).toContain("text-chart-2");
    expect(props.icons.warning.props.className).toContain("text-chart-3");
    expect(props.icons.error.props.className).toContain("text-destructive");
    expect(props.icons.loading.props.className).toContain("motion-reduce:animate-none");
    expect(props.toastOptions?.classNames?.toast).toBeUndefined();
  });
});
