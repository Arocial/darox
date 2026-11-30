"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { UIMessage } from "ai";
import {
  Loader2Icon,
  MonitorSmartphoneIcon,
  RefreshCwIcon,
  UnplugIcon,
  WifiOffIcon,
} from "lucide-react";
import type { WebSocketChatTransport } from "@/components/darox-ui/websocket-chat-transport";
import {
  type ChatConnectionPhase,
  RECONNECT_PILL_GRACE_MS,
  deriveConnectionPhase,
  isPreservedBusy,
  shouldShowConnectionPill,
} from "@/components/darox-ui/chat-connection-state";
import { refreshActiveBackend } from "@/lib/manager-monitor";
import { cn } from "@/lib/utils";

export type ChatConnectionContextValue = {
  phase: ChatConnectionPhase;
  isConnected: boolean;
  lastKnownBusy: boolean;
  preservedBusy: boolean;
  showPill: boolean;
  retrying: boolean;
  retry: () => void;
  revealStatus: () => void;
};

const DEFAULT_CONNECTION_STATE: ChatConnectionContextValue = {
  phase: "connected",
  isConnected: true,
  lastKnownBusy: false,
  preservedBusy: false,
  showPill: false,
  retrying: false,
  retry: () => {},
  revealStatus: () => {},
};

export const ChatConnectionContext = createContext<ChatConnectionContextValue>(
  DEFAULT_CONNECTION_STATE,
);

export function useChatConnection(): ChatConnectionContextValue {
  return useContext(ChatConnectionContext);
}

export function ChatConnectionProvider({
  transport,
  active,
  snapshotReady,
  lastKnownBusy,
  resume,
  children,
}: {
  transport: WebSocketChatTransport<UIMessage>;
  active: boolean;
  snapshotReady: boolean;
  lastKnownBusy: boolean;
  resume: () => void;
  children: ReactNode;
}) {
  const [socketConnected, setSocketConnected] = useState(transport.connected);
  const [replaced, setReplaced] = useState(transport.replaced);
  const [unloaded, setUnloaded] = useState(transport.unloaded);
  const [online, setOnline] = useState(() =>
    typeof navigator !== "undefined" ? navigator.onLine : true,
  );
  const [attempt, setAttempt] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const [graceElapsed, setGraceElapsed] = useState(false);
  const [revealRequested, setRevealRequested] = useState(false);

  // Track transport and network state even while a tab is hidden so returning
  // to it immediately reflects the real connection state without a stale frame.
  useEffect(() => {
    setSocketConnected(transport.connected);
    setReplaced(transport.replaced);
    setUnloaded(transport.unloaded);

    const offDisconnect = transport.onDisconnect((code) => {
      setSocketConnected(false);
      setReplaced(code === 4000);
      setUnloaded(transport.unloaded);
    });
    const offState = transport.onState(() => {
      if (transport.connected) {
        setSocketConnected(true);
        setReplaced(false);
      }
    });
    const handleOnline = () => setOnline(true);
    const handleOffline = () => setOnline(false);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      offDisconnect();
      offState();
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, [transport]);

  useEffect(() => {
    if (!active) return;
    setSocketConnected(transport.connected);
    setReplaced(transport.replaced);
    setUnloaded(transport.unloaded);

    let disposed = false;
    let reconnecting = false;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const recover = async (force = false) => {
      if (
        disposed ||
        reconnecting ||
        transport.replaced ||
        transport.unloaded ||
        document.hidden ||
        !navigator.onLine
      )
        return;
      if (!force && transport.connected) return;
      reconnecting = true;
      setRetrying(true);
      clearTimeout(timer);
      if (!transport.connected) setSocketConnected(false);
      try {
        const current = await refreshActiveBackend();
        if (disposed || transport.replaced || transport.unloaded) return;
        if (!current) {
          scheduleRetry();
          return;
        }
        transport.close();
        await transport.waitForState();
        if (!disposed) {
          setSocketConnected(true);
          failures = 0;
          resume();
        }
      } catch {
        if (!disposed && !transport.replaced && !transport.unloaded) {
          transport.close();
          scheduleRetry();
        }
      } finally {
        reconnecting = false;
        if (!disposed) setRetrying(false);
      }
    };

    function scheduleRetry() {
      if (transport.connected) return;
      clearTimeout(timer);
      timer = setTimeout(
        () => void recover(),
        Math.min(1000 * 2 ** failures++, 30000),
      );
    }

    const offDisconnect = transport.onDisconnect((code) => {
      setSocketConnected(false);
      setReplaced(code === 4000);
      clearTimeout(timer);
      setUnloaded(transport.unloaded);
      if (!transport.replaced && !transport.unloaded) {
        timer = setTimeout(() => void recover(), 1000);
      }
    });
    const foreground = () => {
      if (!document.hidden) void recover();
    };
    const handleOnline = () => void recover(true);
    window.addEventListener("online", handleOnline);
    document.addEventListener("visibilitychange", foreground);
    void recover();

    return () => {
      disposed = true;
      setRetrying(false);
      clearTimeout(timer);
      offDisconnect();
      window.removeEventListener("online", handleOnline);
      document.removeEventListener("visibilitychange", foreground);
    };
  }, [transport, active, resume, attempt]);

  const phase = deriveConnectionPhase({
    connected: socketConnected && snapshotReady,
    unloaded,
    replaced,
    online,
  });

  useEffect(() => {
    if (phase === "connected") {
      setGraceElapsed(false);
      setRevealRequested(false);
      return;
    }
    if (phase !== "reconnecting" || !active) {
      setGraceElapsed(false);
      return;
    }
    const timer = setTimeout(() => {
      setGraceElapsed(true);
    }, RECONNECT_PILL_GRACE_MS);
    return () => clearTimeout(timer);
  }, [phase, active]);

  const retry = useCallback(() => {
    transport.replaced = false;
    setReplaced(false);
    setRevealRequested(true);
    setAttempt((value) => value + 1);
  }, [transport]);

  const revealStatus = useCallback(() => {
    setRevealRequested(true);
  }, []);

  const value = useMemo<ChatConnectionContextValue>(() => {
    const isConnected = phase === "connected";
    const preservedBusy = isPreservedBusy({ phase, lastKnownBusy });
    const showPill = shouldShowConnectionPill({
      phase,
      graceElapsed,
      revealRequested,
    });
    return {
      phase,
      isConnected,
      lastKnownBusy,
      preservedBusy,
      showPill,
      retrying,
      retry,
      revealStatus,
    };
  }, [
    phase,
    lastKnownBusy,
    graceElapsed,
    revealRequested,
    retrying,
    retry,
    revealStatus,
  ]);

  return (
    <ChatConnectionContext.Provider value={value}>
      {children}
    </ChatConnectionContext.Provider>
  );
}

export function ConnectionStatusPill() {
  const { phase, preservedBusy, showPill, retrying, retry } =
    useChatConnection();

  if (!showPill) return null;

  const isActionable = phase !== "unloaded" && phase !== "offline";
  const label =
    phase === "unloaded"
      ? "Session unloaded"
      : phase === "replaced"
        ? "Open on another device"
        : phase === "offline"
          ? preservedBusy
            ? "Offline · response paused"
            : "Offline · waiting for network"
          : preservedBusy
            ? "Reconnecting · syncing response…"
            : "Reconnecting…";

  return (
    <div className="mb-2 flex justify-center">
      <div
        role="status"
        aria-live="polite"
        data-slot="darox-connection-pill"
        data-phase={phase}
        className={cn(
          "fade-in slide-in-from-bottom-1 inline-flex animate-in items-center gap-2 rounded-full border bg-popover/95 px-3 py-1 text-foreground/90 text-xs shadow-sm backdrop-blur-md duration-150",
          phase === "replaced"
            ? "border-amber-500/40"
            : phase === "offline"
              ? "border-amber-500/35"
              : "border-border/80",
        )}
      >
        {phase === "reconnecting" && (
          <Loader2Icon className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
        )}
        {phase === "offline" && (
          <WifiOffIcon className="size-3.5 shrink-0 text-amber-500" />
        )}
        {phase === "replaced" && (
          <MonitorSmartphoneIcon className="size-3.5 shrink-0 text-amber-500" />
        )}
        {phase === "unloaded" && (
          <UnplugIcon className="size-3.5 shrink-0 text-muted-foreground" />
        )}
        <span className="truncate">{label}</span>
        {isActionable && (
          <button
            type="button"
            onClick={retry}
            disabled={retrying && phase !== "replaced"}
            className={cn(
              "inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 font-medium text-xs transition-colors disabled:opacity-50",
              phase === "replaced"
                ? "bg-primary text-primary-foreground hover:bg-primary/90"
                : "text-foreground/80 hover:bg-accent hover:text-foreground",
            )}
          >
            {phase !== "replaced" && (
              <RefreshCwIcon
                className={cn("size-3", retrying && "animate-spin")}
              />
            )}
            <span>{phase === "replaced" ? "Use here" : "Retry"}</span>
          </button>
        )}
      </div>
    </div>
  );
}

export function PreservedBusyIndicator() {
  const { phase, preservedBusy } = useChatConnection();

  if (!preservedBusy) return null;

  const label =
    phase === "offline"
      ? "Response in progress — paused while offline"
      : phase === "replaced"
        ? "Response in progress on another device"
        : "Response in progress — reconnecting…";

  return (
    <div
      role="status"
      aria-live="polite"
      data-slot="darox-preserved-busy"
      className="fade-in flex animate-in items-center gap-2 px-2 text-muted-foreground text-xs duration-150"
    >
      <span className="inline-block size-2 shrink-0 animate-pulse rounded-full bg-amber-500/80" />
      <span>{label}</span>
    </div>
  );
}
