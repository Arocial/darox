export const NO_WORKSPACE_LABEL = "No workspace";
const NO_WORKSPACE_HISTORY_KEY = "cmd_history:__no_workspace__";

export function normalizeWorkspace(workspace?: string | null): string | null {
  return typeof workspace === "string" && workspace.length > 0
    ? workspace
    : null;
}

export function workspaceDisplayName(workspace?: string | null): string {
  const normalized = normalizeWorkspace(workspace);
  if (!normalized) return NO_WORKSPACE_LABEL;
  return normalized.split(/[\\/]/).filter(Boolean).pop() || normalized;
}

export function workspaceHistoryKey(workspace: string | null): string {
  const normalized = normalizeWorkspace(workspace);
  return normalized ? `cmd_history:${normalized}` : NO_WORKSPACE_HISTORY_KEY;
}
