"use client";

import { createContext, useContext } from "react";
import { workspaceHistoryKey } from "@/lib/workspace";

const MISSING_WORKSPACE = Symbol("missing-workspace");

export const WorkspaceContext = createContext<
  string | null | typeof MISSING_WORKSPACE
>(MISSING_WORKSPACE);

export function useWorkspace(): string | null {
  const workspace = useContext(WorkspaceContext);
  if (workspace === MISSING_WORKSPACE) {
    throw new Error(
      "useWorkspace must be used within a WorkspaceContext.Provider",
    );
  }
  return workspace;
}

export function historyKey(workspace: string | null): string {
  return workspaceHistoryKey(workspace);
}
