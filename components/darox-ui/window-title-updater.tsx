"use client";

import { useEffect } from "react";
import { useAgentTabs } from "@/components/darox-ui/agent-store";
import { workspaceDisplayName } from "@/lib/workspace";

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

export function WindowTitleUpdater() {
  const activeId = useAgentTabs((s) => s.activeId);
  const tabs = useAgentTabs((s) => s.tabs);
  const isBusy = useAgentTabs((s) => s.isBusy);
  const completionUnread = useAgentTabs((s) => s.completionUnread);

  useEffect(() => {
    let intervalId: NodeJS.Timeout | undefined;

    if (!activeId) {
      document.title = "Darox";
      return;
    }

    const activeTab = tabs.find((t) => t.id === activeId);
    if (!activeTab) {
      document.title = "Darox";
      return;
    }

    const dirName = workspaceDisplayName(activeTab.workspace);
    const hasBusy = Object.values(isBusy[activeId] || {}).some((v) => v);
    const hasUnreadCompletion = Object.values(
      completionUnread[activeId] || {},
    ).some((v) => v);

    if (hasUnreadCompletion) {
      document.title = `● ${dirName} - Darox`;
    } else if (hasBusy) {
      let frameIndex = 0;
      const updateTitle = () => {
        document.title = `${SPINNER_FRAMES[frameIndex]} ${dirName} - Darox`;
        frameIndex = (frameIndex + 1) % SPINNER_FRAMES.length;
      };
      updateTitle(); // Initial set
      intervalId = setInterval(updateTitle, 80);
    } else {
      document.title = `${dirName} - Darox`;
    }

    return () => {
      if (intervalId) clearInterval(intervalId);
    };
  }, [activeId, tabs, isBusy, completionUnread]);

  return null;
}
