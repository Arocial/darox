export type ChatConnectionPhase =
  | "connected"
  | "reconnecting"
  | "offline"
  | "replaced"
  | "unloaded";

export type ConnectionPillIcon =
  | "reconnecting"
  | "disconnected"
  | "offline"
  | "replaced"
  | "unloaded";

export type ConnectionPillAction = "retry" | "use-here" | null;

export type ConnectionPillView = {
  icon: ConnectionPillIcon;
  label: string;
  action: ConnectionPillAction;
  tone: "default" | "warning";
};

export const RECONNECT_PILL_GRACE_MS = 500;

export function deriveConnectionPhase({
  connected,
  unloaded,
  replaced,
  online,
}: {
  connected: boolean;
  unloaded: boolean;
  replaced: boolean;
  online: boolean;
}): ChatConnectionPhase {
  if (connected) return "connected";
  if (unloaded) return "unloaded";
  if (replaced) return "replaced";
  if (!online) return "offline";
  return "reconnecting";
}

export function shouldShowConnectionPill({
  phase,
  graceElapsed,
  revealRequested,
}: {
  phase: ChatConnectionPhase;
  graceElapsed: boolean;
  revealRequested: boolean;
}): boolean {
  if (phase === "connected") return false;
  if (phase === "reconnecting") return graceElapsed || revealRequested;
  return true;
}

export function isPreservedBusy({
  phase,
  lastKnownBusy,
}: {
  phase: ChatConnectionPhase;
  lastKnownBusy: boolean;
}): boolean {
  return phase !== "connected" && phase !== "unloaded" && lastKnownBusy;
}

export function canMutateChat({
  phase,
  agentStatus,
}: {
  phase: ChatConnectionPhase;
  agentStatus: string;
}): boolean {
  return agentStatus !== "closed" && phase === "connected";
}

export function canEditDraft({
  phase,
  agentStatus,
}: {
  phase: ChatConnectionPhase;
  agentStatus: string;
}): boolean {
  return agentStatus !== "closed" && phase !== "unloaded";
}

export function getConnectionPillView({
  phase,
  preservedBusy,
  retrying,
}: {
  phase: ChatConnectionPhase;
  preservedBusy: boolean;
  retrying: boolean;
}): ConnectionPillView | null {
  if (phase === "connected") return null;
  if (phase === "unloaded") {
    return {
      icon: "unloaded",
      label: "Session unloaded",
      action: null,
      tone: "default",
    };
  }
  if (phase === "replaced") {
    return {
      icon: "replaced",
      label: "Open on another device",
      action: "use-here",
      tone: "warning",
    };
  }
  if (phase === "offline") {
    return {
      icon: "offline",
      label: preservedBusy
        ? "Offline · response paused"
        : "Offline · waiting for network",
      action: null,
      tone: "warning",
    };
  }
  if (retrying) {
    return {
      icon: "reconnecting",
      label: preservedBusy
        ? "Reconnecting · syncing response…"
        : "Reconnecting…",
      action: null,
      tone: "default",
    };
  }
  return {
    icon: "disconnected",
    label: preservedBusy
      ? "Connection lost · response paused"
      : "Connection lost",
    action: "retry",
    tone: "default",
  };
}
