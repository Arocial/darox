import {
  containsSession,
  type SessionView,
  sessionToAgentTab,
  useAgentTabs,
} from "@/components/darox-ui/agent-store";
import {
  profileKey,
  useBackendStore,
} from "@/components/darox-ui/backend-store";
import type {
  TurnNotificationInput,
  TurnNotificationTarget,
} from "@/electron/turn-notifications";
import { managerRequest } from "@/lib/manager-client";
import { refreshManager } from "@/lib/manager-monitor";
import { normalizeWorkspace } from "@/lib/workspace";

let latestActivation = 0;

export async function focusNotificationSession(
  target: TurnNotificationTarget,
): Promise<void> {
  const activation = ++latestActivation;
  const { managerId, profileId, startedAt, sessionPath } = target;
  const rootId = sessionPath.split("/", 1)[0];
  if (!rootId || rootId === "." || rootId === "..") return;
  const initial = useBackendStore.getState();
  const manager = initial.managers.find((m) => m.id === managerId);
  if (!manager) return;

  const sourceId = profileKey(managerId, profileId);
  const sourceWorkspace = () => {
    const agents = useAgentTabs.getState();
    return useBackendStore.getState().activeBackendId === sourceId
      ? agents
      : agents.backendWorkspaces[sourceId];
  };
  const canFocus = () => {
    const current = useBackendStore.getState();
    const connection = current.connections[managerId];
    const profile = connection?.profiles.find((p) => p.id === profileId);
    return (
      activation === latestActivation &&
      current.managers.includes(manager) &&
      current.activeManagerId === initial.activeManagerId &&
      current.activeProfile === initial.activeProfile &&
      current.connectionRevision === initial.connectionRevision &&
      connection?.status === "connected" &&
      profile?.status === "running" &&
      (profile.started_at ?? null) === startedAt &&
      !sourceWorkspace()?.closingSessionIds.has(rootId)
    );
  };
  const path = `/${encodeURIComponent(profileId)}/proxy/api/sessions/${encodeURIComponent(rootId)}`;
  const targetTab = (session: SessionView) => {
    if (
      session.id !== rootId ||
      session.path.length !== 1 ||
      session.path[0] !== rootId
    )
      return null;
    const tab = sessionToAgentTab(session);
    return containsSession(tab, sessionPath) ? tab : null;
  };

  try {
    if (!(await refreshManager(managerId)) || !canFocus()) return;
    const previousTab = sourceWorkspace()?.tabs.find(
      (tab) => tab.id === rootId,
    );
    // Validate the exact target before loading anything or changing profiles.
    const session = await managerRequest<SessionView>(manager, path);
    let tab = targetTab(session);
    if (!tab || !canFocus()) return;
    if (!session.active) {
      const loaded = await managerRequest<SessionView>(
        manager,
        `${path}/start`,
        "POST",
      );
      tab = targetTab(loaded);
      if (!loaded.active || !tab || !canFocus()) return;
      // The source may not be monitored while another Manager is selected.
      if (!(await refreshManager(managerId)) || !canFocus()) return;
    }
    const current = useBackendStore.getState();
    if (!current.selectRunningProfile(managerId, profileId, startedAt)) return;

    const revisionChanged =
      useBackendStore.getState().connectionRevision !==
      current.connectionRevision;
    useAgentTabs
      .getState()
      .focusSession(
        tab,
        sessionPath,
        revisionChanged ? undefined : previousTab,
      );
  } catch {
    // The window is already visible; an unavailable session is not actionable.
  }
}

export function listenForTurnNotificationClicks(): (() => void) | undefined {
  const api = window.darox;
  if (!api?.onTurnNotificationClick || !api.takeTurnNotificationTarget) return;
  const take = () => {
    void api
      .takeTurnNotificationTarget()
      .then((target) => {
        if (target) void focusNotificationSession(target);
      })
      .catch(console.error);
  };
  const unsubscribe = api.onTurnNotificationClick(take);
  take();
  return unsubscribe;
}

export async function notifyTurnCompletion(
  agentName: string,
  workspace: string | null,
  sessionPath: string,
  apiBase: string,
): Promise<void> {
  const backend = useBackendStore.getState();
  const managerId = backend.activeManagerId;
  const profileId = backend.activeProfile;
  const profile =
    managerId &&
    backend.connections[managerId]?.profiles.find((p) => p.id === profileId);
  const target =
    managerId && profile && backend.apiBase === apiBase
      ? {
          managerId,
          profileId,
          startedAt: profile.started_at ?? null,
          sessionPath,
        }
      : null;
  const normalizedWorkspace = normalizeWorkspace(workspace);
  const input: TurnNotificationInput = {
    title: `Turn completed: ${agentName}`,
    body: normalizedWorkspace
      ? `Task completed in ${normalizedWorkspace}`
      : "Task completed",
    target,
  };
  try {
    if (await window.darox?.showTurnNotification?.(input)) return;
  } catch (error) {
    console.error("Failed to show desktop notification", error);
  }

  if (!("Notification" in window) || Notification.permission === "denied")
    return;
  try {
    if (
      Notification.permission !== "granted" &&
      (await Notification.requestPermission()) !== "granted"
    )
      return;
    const notification = new Notification(input.title, { body: input.body });
    notification.onclick = () => {
      window.focus();
      notification.close();
      if (target) void focusNotificationSession(target);
    };
  } catch (error) {
    console.error("Failed to show browser notification", error);
  }
}
