"use client";

import { HistoryIcon } from "lucide-react";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar";
import { HistoryDialog } from "./history-dialog";

export function HistoryEntry() {
  return <SidebarMenu>
    <SidebarMenuItem>
      <HistoryDialog trigger={<SidebarMenuButton><HistoryIcon aria-hidden="true" /><span>Version history</span></SidebarMenuButton>} />
    </SidebarMenuItem>
  </SidebarMenu>;
}
