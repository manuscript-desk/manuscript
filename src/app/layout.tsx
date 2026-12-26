import type { Metadata } from "next";
import { Inter, JetBrains_Mono, Source_Serif_4 } from "next/font/google";
import { cookies } from "next/headers";

import { WritingWindow } from "@/components/writing/window";
import { AppSidebar } from "@/components/app-sidebar";
import { SectionSearchProvider } from "@/components/section-search";
import { ThemeProvider } from "@/components/theme-provider";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { getThesis } from "@/lib/data";
import "./globals.css";

// The layout reads the thesis, so no page under it, the not-found page included, may be rendered once at build time.
export const dynamic = "force-dynamic";

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  display: "swap",
});
const sourceSerif4 = Source_Serif_4({
  variable: "--font-source-serif-4",
  subsets: ["latin"],
  weight: ["400", "600"],
  display: "swap",
});
const jetbrainsMono = JetBrains_Mono({
  variable: "--font-jetbrains-mono",
  subsets: ["latin"],
  weight: ["400", "500"],
  display: "swap",
});

export async function generateMetadata(): Promise<Metadata> {
  const loaded = await getThesis();
  return {
    title: { default: "Manuscript", template: "%s · Manuscript" },
    description: loaded.ok ? loaded.title : "Write the thesis with an agent, and keep what is right.",
  };
}

export default async function RootLayout({ children }: LayoutProps<"/">) {
  const [loaded, cookieStore] = await Promise.all([getThesis(), cookies()]);
  const chapters = loaded.ok ? loaded.chapters : [];
  const sidebarCookie = cookieStore.get("sidebar_state")?.value;
  const defaultOpen = sidebarCookie === undefined ? true : sidebarCookie !== "false";

  return (
    <html
      lang="en-GB"
      suppressHydrationWarning
      className={`${inter.variable} ${sourceSerif4.variable} ${jetbrainsMono.variable} antialiased`}
    >
      <body>
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-[var(--e2-radius-control)] focus:border focus:border-[var(--e2-border-control)] focus:bg-[var(--e2-surface-raised)] focus:px-3 focus:py-1.5 focus:text-sm focus:font-medium focus:text-[var(--e2-ink)] focus:outline-2 focus:outline-offset-2 focus:outline-[var(--e2-primary)]"
        >
          Skip to content
        </a>
        <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
          <TooltipProvider>
            <SectionSearchProvider chapters={chapters}>
              <SidebarProvider defaultOpen={defaultOpen} className="h-svh min-h-0 overflow-hidden">
                <AppSidebar chapters={chapters} title={loaded.ok ? loaded.title : "No thesis found"} />
                <SidebarInset id="main-content" tabIndex={-1} className="min-h-0 min-w-0 overflow-hidden outline-none">
                  <WritingWindow>{children}</WritingWindow>
                </SidebarInset>
              </SidebarProvider>
            </SectionSearchProvider>
          </TooltipProvider>
          <Toaster position="top-center" />
        </ThemeProvider>
      </body>
    </html>
  );
}
