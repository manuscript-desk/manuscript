"use client";

import Link from "next/link";
import { Fragment, type ReactNode } from "react";

import { SectionSearchButton, useOptionalSectionSearch } from "@/components/section-search";
import { ThemeToggle } from "@/components/theme-toggle";
import {
  Breadcrumb,
  BreadcrumbEllipsis,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Separator } from "@/components/ui/separator";
import { SidebarTrigger } from "@/components/ui/sidebar";

export interface Crumb {
  label: string;
  href?: string;
}

function CrumbMenu({ items }: { items: Crumb[] }) {
  const title = items.map((item) => item.label).join(" › ");
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Show parent sections"
            title={title}
            className="text-muted-foreground"
          />
        }
      >
        <BreadcrumbEllipsis />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-44 max-w-72">
        {items.map((item, index) => (
          <DropdownMenuItem
            key={`${item.label}-${index}`}
            render={item.href ? <Link href={item.href} /> : undefined}
            title={item.label}
          >
            <span className="truncate">{item.label}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function SiteHeader({ crumbs, children }: { crumbs: Crumb[]; children?: ReactNode }) {
  const search = useOptionalSectionSearch();
  const fallbackSearch = !children && search?.hasChapters ? (
    <SectionSearchButton onOpen={search.openSearch} />
  ) : null;
  const actions = children ?? fallbackSearch;
  const first = crumbs[0];
  const last = crumbs.at(-1);
  const ancestors = crumbs.length > 1 ? crumbs.slice(0, -1) : [];
  const middle = crumbs.length > 2 ? crumbs.slice(1, -1) : [];

  return (
    <header className="@container sticky top-0 z-10 flex h-12 shrink-0 items-center gap-1.5 border-b border-[var(--e2-hairline)] bg-[var(--e2-page)] px-3 sm:gap-2">
      <SidebarTrigger className="shrink-0" />
      <Separator orientation="vertical" className="mr-1 shrink-0 self-center data-[orientation=vertical]:h-4" />
      <Breadcrumb className="min-w-0 flex-1 overflow-hidden">
        <BreadcrumbList className="min-w-0 flex-nowrap">
          {crumbs.length === 1 && first && (
            <BreadcrumbItem className="min-w-[6rem] flex-1">
              <BreadcrumbPage title={first.label} className="block min-w-[6rem] truncate font-medium text-[var(--e2-ink)]">
                {first.label}
              </BreadcrumbPage>
            </BreadcrumbItem>
          )}
          {crumbs.length > 1 && first && last && (
            <>
              <BreadcrumbItem className="hidden shrink-0 @xl:inline-flex">
                {first.href ? (
                  <BreadcrumbLink render={<Link href={first.href} />} title={first.label} className="whitespace-nowrap">
                    {first.label}
                  </BreadcrumbLink>
                ) : (
                  <span title={first.label} className="whitespace-nowrap">{first.label}</span>
                )}
              </BreadcrumbItem>
              <BreadcrumbSeparator className="hidden shrink-0 @xl:inline-flex" />

              <BreadcrumbItem className={middle.length > 0 ? "shrink-0 @3xl:hidden" : "shrink-0 @xl:hidden"}>
                <CrumbMenu items={ancestors} />
              </BreadcrumbItem>
              <BreadcrumbSeparator className={middle.length > 0 ? "shrink-0 @3xl:hidden" : "shrink-0 @xl:hidden"} />

              {middle.map((crumb, index) => (
                <Fragment key={`${crumb.label}-${index}`}>
                  <BreadcrumbItem className="hidden min-w-0 max-w-44 @3xl:inline-flex">
                    {crumb.href ? (
                      <BreadcrumbLink render={<Link href={crumb.href} />} title={crumb.label} className="truncate">
                        {crumb.label}
                      </BreadcrumbLink>
                    ) : (
                      <span title={crumb.label} className="truncate">{crumb.label}</span>
                    )}
                  </BreadcrumbItem>
                  <BreadcrumbSeparator className="hidden shrink-0 @3xl:inline-flex" />
                </Fragment>
              ))}

              <BreadcrumbItem className="min-w-[6rem] flex-1">
                <BreadcrumbPage title={last.label} className="block min-w-[6rem] truncate font-medium text-[var(--e2-ink)]">
                  {last.label}
                </BreadcrumbPage>
              </BreadcrumbItem>
            </>
          )}
        </BreadcrumbList>
      </Breadcrumb>
      {actions && (
        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2 @max-2xl:[&_button[aria-label='Go_to_section']>kbd]:hidden @max-2xl:[&_button[aria-label='Go_to_section']>span]:hidden @max-2xl:[&_button[aria-label='Go_to_section']]:gap-0 @max-2xl:[&_button[aria-label='Go_to_section']]:px-2">
          {actions}
        </div>
      )}
      {actions && <Separator orientation="vertical" className="mx-1 shrink-0 self-center data-[orientation=vertical]:h-4" />}
      <ThemeToggle />
    </header>
  );
}
