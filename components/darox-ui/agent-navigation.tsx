"use client";

import { useCallback, useEffect, useState } from "react";
import { MenuIcon } from "lucide-react";
import { AgentTabBar } from "@/components/darox-ui/agent-tab-bar";
import { useAgentTabs } from "@/components/darox-ui/agent-store";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { workspaceDisplayName } from "@/lib/workspace";

export function AgentNavigation() {
  const [mobile, setMobile] = useState(false);
  const [open, setOpen] = useState(false);
  const closeSessions = useCallback(() => setOpen(false), []);
  const activeTab = useAgentTabs((state) =>
    state.tabs.find((tab) => tab.id === state.activeId),
  );
  const title = activeTab ? workspaceDisplayName(activeTab.workspace) : "Darox";
  useEffect(() => {
    const media = window.matchMedia("(max-width: 767px)");
    const update = () => setMobile(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  if (!mobile) return <AgentTabBar />;
  return (
    <div className="flex shrink-0 items-center gap-2 border-b px-2 py-1">
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            aria-label="Open sessions and settings"
          >
            <MenuIcon />
          </Button>
        </DialogTrigger>
        <DialogContent
          className="flex h-[85dvh] w-80 flex-col overflow-hidden p-0 pt-6"
          aria-describedby={undefined}
        >
          <DialogTitle className="px-4">Sessions and settings</DialogTitle>
          <div className="flex min-h-0 flex-1 overflow-hidden [&>div]:w-full">
            <AgentTabBar
              onEnterSession={closeSessions}
              onProfileSelected={closeSessions}
            />
          </div>
        </DialogContent>
      </Dialog>
      <span
        className="min-w-0 truncate font-medium text-sm"
        title={activeTab?.workspace ?? undefined}
      >
        {title}
      </span>
    </div>
  );
}
