"use client";
import {
  useState,
  useEffect,
  useMemo,
  useRef,
  useCallback,
  useReducer,
} from "react";
import { Chat, useChat } from "@ai-sdk/react";
import { toast } from "sonner";
import { useAISDKRuntime } from "@assistant-ui/react-ai-sdk";
import { AssistantRuntimeProvider } from "@assistant-ui/react";
import { Thread } from "@/components/assistant-ui/thread";
import { ChatConnectionProvider } from "@/components/darox-ui/connection-recovery";
import {
  useAgentTabs,
  agentDisplayName,
  sessionToAgentTab,
  type AgentTab,
  type SessionView,
} from "@/components/darox-ui/agent-store";
import {
  createChatSnapshotTracker,
  getChatRuntimeError,
  startChatConnection,
} from "@/components/darox-ui/chat-connection-lifecycle";
import {
  getAcknowledgedInputClientId,
  getStartedUserEcho,
  getUserInputId,
} from "@/components/darox-ui/chat-input-ack";
import { AgentIdContext } from "@/components/darox-ui/agent-id-context";
import { SessionPathContext } from "@/components/darox-ui/session-path-context";
import { AgentNameContext } from "@/components/darox-ui/agent-name-context";
import { AgentStatusContext } from "@/components/darox-ui/agent-status-context";
import { WorkspaceContext } from "@/components/darox-ui/workspace-context";
import { useBackendStore } from "@/components/darox-ui/backend-store";
import {
  acquireTransport,
  releaseTransport,
  httpBaseToWsUrl,
  WebSocketConnectionClosedError,
  SESSION_UNLOADED_CLOSE_CODE,
  type BackendCommand,
  type SessionState,
  type WebSocketChatTransport,
} from "@/components/darox-ui/websocket-chat-transport";
import { ModelPill } from "@/components/darox-ui/model-pill";
import { notifyTurnCompletion } from "@/lib/turn-notifications";
import { useBackendCommands } from "@/hooks/use-backend-commands";
import {
  ChatSubmitContext,
  PendingUserMessagesContext,
} from "@/components/darox-ui/chat-submit-context";
import {
  updatePendingUserMessages,
  USER_INPUT_CONFIRMATION_TIMEOUT_MS,
} from "@/components/darox-ui/pending-user-messages";
import type { UIMessage } from "ai";
import {
  CommandInputsContext,
  type CommandInputItem,
} from "@/components/darox-ui/command-input-context";
import {
  useStreamModeStore,
  type StreamMode,
} from "@/components/darox-ui/stream-mode-store";
import {
  CompactionMarkersContext,
  type CompactionMarkerItem,
} from "@/components/darox-ui/compaction-marker-context";
import { InlineTimelineDataUIs } from "@/components/darox-ui/inline-timeline-data-uis";
import {
  parseCompactionState,
  updateInlineCommandInMessages,
} from "@/components/darox-ui/inline-timeline-parts";

function getClientMessageId(message: UIMessage): string | undefined {
  if (message.role !== "user") return undefined;
  const metadata = message.metadata as
    | {
        custom?: {
          chatInputEventResult?: { client_message_id?: unknown };
        };
      }
    | undefined;
  const clientMessageId =
    metadata?.custom?.chatInputEventResult?.client_message_id;
  return typeof clientMessageId === "string" ? clientMessageId : undefined;
}

function ensureUniqueMessageIds(messages: UIMessage[]): UIMessage[] {
  const usedIds = new Set<string>();

  // Avoid copying a history that needs no ID repairs.
  if (
    messages.every((message) => {
      if (usedIds.has(message.id)) return false;
      usedIds.add(message.id);
      return true;
    })
  ) {
    return messages;
  }

  usedIds.clear();

  return messages.map((message, index) => {
    if (!usedIds.has(message.id)) {
      usedIds.add(message.id);
      return message;
    }

    // A retained turn can contain multiple user inputs. Older backends may
    // assign all of their started message echoes the retained turn's message
    // id, even though user_input_id identifies distinct timeline boundaries.
    const stableDisambiguator = getUserInputId(message) ?? String(index);
    const baseId = `${message.id}:duplicate:${stableDisambiguator}`;
    let uniqueId = baseId;
    let suffix = 1;
    while (usedIds.has(uniqueId)) {
      uniqueId = `${baseId}:${suffix++}`;
    }
    usedIds.add(uniqueId);
    return { ...message, id: uniqueId };
  });
}

function reconcileServerUserMessages(
  current: UIMessage[],
  serverMessages: UIMessage[],
): UIMessage[] {
  const next = [...current];
  for (const serverMessage of serverMessages) {
    const clientMessageId = getClientMessageId(serverMessage);
    const optimisticIndex =
      clientMessageId === undefined
        ? -1
        : next.findIndex(
            (message) => getClientMessageId(message) === clientMessageId,
          );
    if (optimisticIndex === -1) next.push(serverMessage);
    else next[optimisticIndex] = serverMessage;
  }
  return next;
}

function preserveUserMessageIds(
  current: UIMessage[],
  snapshot: UIMessage[],
): UIMessage[] {
  const currentUserIdsByInputId = new Map<string, string>();
  for (const message of current) {
    const userInputId = getUserInputId(message);
    if (userInputId !== undefined) {
      currentUserIdsByInputId.set(userInputId, message.id);
    }
  }

  const preserved = snapshot.map((message) => {
    const userInputId = getUserInputId(message);
    const currentId =
      userInputId === undefined
        ? undefined
        : currentUserIdsByInputId.get(userInputId);
    return currentId === undefined ? message : { ...message, id: currentId };
  });

  return ensureUniqueMessageIds(preserved);
}

function AgentChat({
  agentId,
  sessionPath,
  agentName,
  agentTitle,
  status,
  workspace,
  initialState,
  transport,
  visible,
}: {
  agentId: string;
  sessionPath: string;
  agentName: string;
  agentTitle: string | null;
  status: string;
  workspace: string | null;
  initialState: SessionState | null;
  transport: WebSocketChatTransport<UIMessage>;
  visible: boolean;
}) {
  const apiBase = useBackendStore((s) => s.apiBase);
  const [sdkChat] = useState(
    () =>
      new Chat({
        id: `${agentId}:${agentName}`,
        transport,
        messages: initialState
          ? ensureUniqueMessageIds(initialState.history)
          : [],
      }),
  );
  const chat = useChat({ chat: sdkChat, experimental_throttle: 150 });
  const latestUserMessageId = chat.messages.findLast(
    (message) => message.role === "user",
  )?.id;
  useEffect(() => {
    const store = useAgentTabs.getState();
    const root = store.tabs.find((tab) => tab.id === agentId);
    if (latestUserMessageId && root?.path.join("/") === sessionPath) {
      void store.loadSessions();
    }
  }, [agentId, sessionPath, latestUserMessageId]);

  const resumePromiseRef = useRef<Promise<void> | null>(null);
  const timelineReadyRef = useRef(false);
  const [snapshotReady, setSnapshotReady] = useState(initialState !== null);
  const seenClientMessageIdsRef = useRef(new Set<string>());
  const [subscribeToSnapshots] = useState(() =>
    createChatSnapshotTracker(initialState, sdkChat),
  );
  const [pendingUserMessages, updatePending] = useReducer(
    updatePendingUserMessages,
    [],
  );
  const confirmationDeadline = pendingUserMessages.find(
    (item) => item.confirmationDeadline !== null,
  )?.confirmationDeadline;
  useEffect(() => {
    if (confirmationDeadline == null) return;
    const timer = setTimeout(
      () =>
        updatePending({
          type: "unconfirm",
          through: Math.max(confirmationDeadline, performance.now()),
        }),
      Math.ceil(confirmationDeadline - performance.now()),
    );
    return () => clearTimeout(timer);
  }, [confirmationDeadline]);
  useEffect(
    () => transport.onDisconnect(() => updatePending({ type: "unconfirm" })),
    [transport],
  );
  const [commandInputs, setCommandInputs] = useState<CommandInputItem[]>([]);
  const [compactionMarkers, setCompactionMarkers] = useState<
    CompactionMarkerItem[]
  >([]);
  const applyUserBoundary = useCallback(
    (cmd: BackendCommand) => {
      const message = getStartedUserEcho(cmd);
      if (!message) return;
      const clientMessageId = cmd.client_message_id;
      if (
        typeof clientMessageId === "string" &&
        seenClientMessageIdsRef.current.has(clientMessageId)
      )
        return;
      if (typeof clientMessageId === "string") {
        seenClientMessageIdsRef.current.add(clientMessageId);
      }
      chat.setMessages((current) =>
        reconcileServerUserMessages(current, [message]),
      );
    },
    [chat.setMessages],
  );

  const resumeChatStream = useCallback(() => {
    if (
      !timelineReadyRef.current ||
      resumePromiseRef.current ||
      !transport.hasTimelineEntries
    )
      return;

    const drain = async () => {
      while (timelineReadyRef.current && transport.hasTimelineEntries) {
        const boundary = transport.takeUserBoundary();
        if (boundary) {
          applyUserBoundary(boundary);
        } else {
          await chat.resumeStream();
        }
      }
    };
    // Register the drain before it can call into the SDK or a state updater.
    const promise = Promise.resolve().then(drain);
    resumePromiseRef.current = promise;
    void promise.then(
      () => {
        resumePromiseRef.current = null;
        resumeChatStream();
      },
      (error: unknown) => {
        resumePromiseRef.current = null;
        console.error("Failed to read chat timeline", error);
      },
    );
  }, [applyUserBoundary, chat.resumeStream, transport]);

  useEffect(
    () => transport.onTimelineReady(resumeChatStream),
    [transport, resumeChatStream],
  );

  useEffect(() => {
    if (status === "closed") {
      transport.close();
    }
  }, [status, transport]);

  const cancelTurn = useCallback(async () => {
    try {
      transport.cancelTurn();
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Failed to stop generation",
      );
    }
  }, [transport]);

  // Recovery streams have no SDK abort signal. Stop the retained backend turn
  // explicitly and keep reading until its busy=false frame closes the stream.
  const runtime = useAISDKRuntime({
    ...chat,
    error: getChatRuntimeError(chat.error),
    stop: cancelTurn,
  });

  const setCompletionUnread = useAgentTabs((s) => s.setCompletionUnread);
  const clearCompletionUnread = useAgentTabs((s) => s.clearCompletionUnread);
  const setBusy = useAgentTabs((s) => s.setBusy);
  const updateAgent = useAgentTabs((s) => s.updateAgent);
  const isActive = useAgentTabs((s) => s.activeId === agentId);
  const busyRef = useRef(false);
  const [lastKnownBusy, setLastKnownBusy] = useState(
    initialState?.busy ?? false,
  );

  useEffect(() => {
    if (status !== "closed") return;
    busyRef.current = false;
    setLastKnownBusy(false);
    setBusy(agentId, agentName, false);
  }, [status, agentId, agentName, setBusy]);

  const applyBusyState = useCallback(
    (busy: boolean) => {
      const turnEnded = busyRef.current && !busy;
      busyRef.current = busy;
      setLastKnownBusy(busy);
      setBusy(agentId, agentName, busy);
      if (busy) setCompletionUnread(agentId, agentName, false);
      if (!turnEnded || (isActive && document.hasFocus())) return;

      setCompletionUnread(agentId, agentName, true);
      void notifyTurnCompletion(
        agentTitle || agentName,
        workspace,
        sessionPath,
        apiBase,
      );
    },
    [
      agentId,
      agentName,
      agentTitle,
      apiBase,
      isActive,
      sessionPath,
      setBusy,
      setCompletionUnread,
      workspace,
    ],
  );

  useEffect(() => {
    if (!isActive) return;

    const handleInteraction = () => {
      clearCompletionUnread(agentId);
    };

    window.addEventListener("focus", handleInteraction);
    return () => {
      window.removeEventListener("focus", handleInteraction);
    };
  }, [isActive, agentId, clearCompletionUnread]);

  // Keep one subscription across visibility changes. Resubscribing would
  // interrupt a pending snapshot application as well as emit the cached state.
  const snapshotCallbacksRef = useRef({ applyBusyState, resumeChatStream });
  useEffect(() => {
    snapshotCallbacksRef.current = { applyBusyState, resumeChatStream };
  }, [applyBusyState, resumeChatStream]);

  useEffect(
    () =>
      subscribeToSnapshots(transport, {
        prepare: (state) => {
          // Replay cannot correlate inputs from a previous socket.
          updatePending({ type: "unconfirm" });
          snapshotCallbacksRef.current.applyBusyState(state.busy);
          // Record timeline markers before commands from the new connection
          // can update them. Only history waits for the old SDK drain.
          setCommandInputs(state.commandInputs);
          setCompactionMarkers(state.compactionMarkers);
        },
        currentDrain: () => resumePromiseRef.current,
        replaceHistory: (state) =>
          chat.setMessages((current) =>
            preserveUserMessageIds(current, state.history),
          ),
        setReady: (ready) => {
          timelineReadyRef.current = ready;
          setSnapshotReady(ready);
          if (ready) snapshotCallbacksRef.current.resumeChatStream();
        },
      }),
    [transport, chat.setMessages, subscribeToSnapshots],
  );

  useBackendCommands(transport, (cmd) => {
    if (cmd.type === "cmd-turn-state") {
      const busy = cmd.busy === true;
      if (cmd.busy === false) updatePending({ type: "unconfirm" });
      applyBusyState(busy);
    } else if (cmd.type === "cmd-client-input") {
      const payload = cmd.payload as
        | {
            type?: unknown;
            status?: unknown;
            command?: unknown;
          }
        | undefined;
      const clientMessageId = getAcknowledgedInputClientId(cmd);
      const inputId = cmd.input_id;
      // A snapshot can replace the ordered boundary before the SDK drains it.
      if (clientMessageId !== undefined) {
        updatePending({ type: "remove", clientMessageId });
      }
      if (cmd.inline === true) return;
      if (
        payload?.type === "command" &&
        payload.status === "accepted" &&
        typeof inputId === "string"
      ) {
        setCommandInputs((current) => {
          const next: CommandInputItem = {
            inputId,
            clientMessageId,
            beforeMessageIndex: chat.messages.length,
            command: payload.command,
            status: "accepted",
          };
          const index = current.findIndex((item) => item.inputId === inputId);
          if (index === -1) return [...current, next];
          return current.map((item, itemIndex) =>
            itemIndex === index ? { ...item, ...next } : item,
          );
        });
        return;
      }
    } else if (cmd.type === "cmd-command-completed") {
      if (cmd.inline === true) return;
      const input = cmd.input as
        | {
            input_id?: unknown;
            payload?: { command?: unknown };
          }
        | undefined;
      const inputId = input?.input_id;
      if (typeof inputId !== "string") return;
      const completedData = {
        inputId,
        command: input?.payload?.command,
        status: typeof cmd.status === "string" ? cmd.status : "error",
        output: typeof cmd.output === "string" ? cmd.output : undefined,
        error: typeof cmd.error === "string" ? cmd.error : undefined,
      };
      if (cmd.inlineUpdate === true) {
        const applyInlineUpdate = () => {
          chat.setMessages((current) => {
            const { messages, updated } = updateInlineCommandInMessages(
              current,
              completedData,
            );
            return updated ? messages : current;
          });
        };
        const drain = resumePromiseRef.current;
        if (drain) void drain.then(applyInlineUpdate, applyInlineUpdate);
        else applyInlineUpdate();
        return;
      }
      setCommandInputs((current) => {
        const existing = current.find((item) => item.inputId === inputId);
        const completed: CommandInputItem = {
          ...completedData,
          clientMessageId: existing?.clientMessageId,
          beforeMessageIndex: chat.messages.length,
        };
        const found = existing !== undefined;
        return found
          ? current.map((item) =>
              item.inputId === inputId
                ? {
                    ...completed,
                    beforeMessageIndex: item.beforeMessageIndex,
                  }
                : item,
            )
          : [...current, completed];
      });
    } else if (cmd.type === "compaction") {
      if (cmd.inline === true) return;
      const compaction = parseCompactionState(cmd);
      if (!compaction) return;
      setCompactionMarkers((current) => {
        if (current.some((marker) => marker.event_id === compaction.event_id)) {
          return current;
        }
        return [
          ...current,
          {
            ...compaction,
            beforeMessageIndex: chat.messages.length,
          },
        ];
      });
    } else if (cmd.type === "cmd-session-tree") {
      updateAgent(sessionToAgentTab(cmd as unknown as SessionView));
    }
  });

  const submitUserMessage = useCallback(
    async (message: UIMessage) => {
      const clientMessageId = getClientMessageId(message);
      if (clientMessageId === undefined) {
        throw new Error("User message is missing a client message id");
      }
      updatePending({
        type: "submit",
        item: {
          clientMessageId,
          message,
          confirmationDeadline:
            performance.now() + USER_INPUT_CONFIRMATION_TIMEOUT_MS,
        },
      });
      try {
        await transport.sendUserInput(message);
      } catch (error) {
        updatePending({ type: "remove", clientMessageId });
        throw error;
      }
    },
    [transport],
  );

  const dismissPendingUserMessage = useCallback((clientMessageId: string) => {
    updatePending({ type: "remove", clientMessageId });
  }, []);

  return (
    <WorkspaceContext.Provider value={workspace}>
      <AgentIdContext.Provider value={agentId}>
        <SessionPathContext.Provider value={sessionPath}>
          <AgentNameContext.Provider value={agentName}>
            <AgentStatusContext.Provider value={status}>
              <ChatSubmitContext.Provider value={submitUserMessage}>
                <PendingUserMessagesContext.Provider
                  value={{
                    messages: pendingUserMessages,
                    dismiss: dismissPendingUserMessage,
                  }}
                >
                  <CompactionMarkersContext.Provider value={compactionMarkers}>
                    <CommandInputsContext.Provider value={commandInputs}>
                      <AssistantRuntimeProvider runtime={runtime}>
                        <ChatConnectionProvider
                          transport={transport}
                          active={visible && status !== "closed"}
                          snapshotReady={snapshotReady}
                          lastKnownBusy={lastKnownBusy}
                          resume={resumeChatStream}
                        >
                          <InlineTimelineDataUIs />
                          <div
                            className="flex h-full flex-col"
                            onMouseDown={() =>
                              isActive && clearCompletionUnread(agentId)
                            }
                            onKeyDown={() =>
                              isActive && clearCompletionUnread(agentId)
                            }
                          >
                            <div className="min-h-0 flex-1">
                              <Thread />
                            </div>
                          </div>
                        </ChatConnectionProvider>
                      </AssistantRuntimeProvider>
                    </CommandInputsContext.Provider>
                  </CompactionMarkersContext.Provider>
                </PendingUserMessagesContext.Provider>
              </ChatSubmitContext.Provider>
            </AgentStatusContext.Provider>
          </AgentNameContext.Provider>
        </SessionPathContext.Provider>
      </AgentIdContext.Provider>
    </WorkspaceContext.Provider>
  );
}

type AgentChatLoaderProps = {
  agentId: string;
  sessionPath: string;
  agentName: string;
  agentTitle: string | null;
  status: string;
  workspace: string | null;
  isActive: boolean;
};

function AgentChatLoader({
  desiredStreamMode,
  ...props
}: AgentChatLoaderProps & { desiredStreamMode: StreamMode }) {
  const apiBase = useBackendStore((state) => state.apiBase);
  const [connectionMode, setConnectionMode] = useState<StreamMode | null>(
    desiredStreamMode,
  );

  useEffect(() => {
    if (props.isActive) {
      setConnectionMode(desiredStreamMode);
    } else if (connectionMode !== desiredStreamMode) {
      setConnectionMode(null);
    }
  }, [connectionMode, desiredStreamMode, props.isActive]);

  if (!connectionMode) return <LoadingChat />;

  const url = httpBaseToWsUrl(apiBase, props.sessionPath, connectionMode);
  return (
    <AgentChatConnection
      key={JSON.stringify([url, props.agentId, props.agentName])}
      {...props}
      url={url}
    />
  );
}

function LoadingChat() {
  return (
    <div className="flex h-full items-center justify-center text-muted-foreground">
      Loading history...
    </div>
  );
}

function AgentChatConnection({
  url,
  isActive,
  ...props
}: AgentChatLoaderProps & { url: string }) {
  const { agentId, agentName } = props;
  const transportIdentity = useBackendStore(
    (state) => `${state.activeBackendId}:${state.connectionRevision}`,
  );
  const [connection, setConnection] = useState<{
    transport: WebSocketChatTransport<UIMessage>;
    initialState: SessionState | null;
  } | null>(null);

  useEffect(() => {
    const transport = acquireTransport(url, transportIdentity);
    const { activeBackendId, connectionRevision } = useBackendStore.getState();
    const offDisconnect = transport.onDisconnect((code) => {
      const current = useBackendStore.getState();
      if (
        code === SESSION_UNLOADED_CLOSE_CODE &&
        current.activeBackendId === activeBackendId &&
        current.connectionRevision === connectionRevision
      ) {
        useAgentTabs.getState().sessionUnloaded(agentId);
      }
    });
    const stop = startChatConnection(
      transport,
      (initialState) => setConnection({ transport, initialState }),
      (error) => {
        if (!(error instanceof WebSocketConnectionClosedError)) {
          console.error("Failed to load session state", error);
        }
        // If an opening timed out before a snapshot, recovery must not
        // mistake that socket for an already usable connection.
        transport.close();
        setConnection({ transport, initialState: null });
      },
    );
    return () => {
      offDisconnect();
      stop();
      releaseTransport(url, transportIdentity);
      useAgentTabs.getState().setBusy(agentId, agentName, false);
    };
    // Status/visibility changes do not replace the Chat or its replay consumer.
  }, [url, agentId, agentName, transportIdentity]);

  if (!connection) return <LoadingChat />;
  return <AgentChat {...props} {...connection} visible={isActive} />;
}

export function AgentTabPanel({
  agentId,
  agentTab,
}: {
  agentId: string;
  agentTab: AgentTab;
}) {
  useEffect(() => {
    void useAgentTabs.getState().hydrateTree(agentId);
  }, [agentId]);

  const agents = useMemo(() => {
    const flatten = (agent: AgentTab): AgentTab[] => [
      agent,
      ...agent.subagents.flatMap(flatten),
    ];
    return flatten(agentTab);
  }, [agentTab]);
  const [activeSubagentId, setActiveSubagentId] = useState(agentTab.id);
  const [mounted, setMounted] = useState<Set<string>>(
    () => new Set([agentTab.id]),
  );
  const activeAgent =
    agents.find((agent) => agent.id === activeSubagentId) ?? agentTab;
  const isRootActive = useAgentTabs((state) => state.activeId === agentId);
  const desiredStreamMode = useStreamModeStore((state) => state.resolvedMode);

  const handleSelect = useCallback((id: string) => {
    setActiveSubagentId(id);
    setMounted((prev) => (prev.has(id) ? prev : new Set(prev).add(id)));
  }, []);

  const notificationSelection = useAgentTabs((state) =>
    state.notificationSelection?.rootId === agentId
      ? state.notificationSelection
      : null,
  );
  useEffect(() => {
    if (!isRootActive || !notificationSelection) return;
    const target = agents.find(
      (agent) => agent.path.join("/") === notificationSelection.sessionPath,
    );
    if (target) handleSelect(target.id);
    useAgentTabs.getState().consumeNotificationSelection(notificationSelection);
  }, [agents, handleSelect, isRootActive, notificationSelection]);

  return (
    <div className="flex h-full min-w-0">
      <div className="relative min-w-0 flex-1" data-slot="agent-chat-area">
        {Array.from(mounted).map((id) => {
          const agent = agents.find((a) => a.id === id);
          if (!agent) return null;
          return (
            <div
              key={id}
              className={`absolute inset-x-0 bottom-0 ${
                agents.length > 1 ? "top-12 md:top-0" : "top-0"
              } ${activeAgent.id === id ? "visible z-10" : "invisible z-0"}`}
            >
              <AgentChatLoader
                agentId={agentId}
                sessionPath={agent.path.join("/")}
                agentName={agent.name}
                agentTitle={agent.title}
                status={agent.status}
                workspace={agent.workspace}
                isActive={isRootActive && activeAgent.id === agent.id}
                desiredStreamMode={desiredStreamMode}
              />
            </div>
          );
        })}
        {isRootActive && (
          <div className="absolute top-3 left-3 z-20">
            <ModelPill
              sessionPath={activeAgent.path.join("/")}
              streamMode={desiredStreamMode}
            />
          </div>
        )}
        {agents.length > 1 && (
          <select
            aria-label="Active agent"
            value={activeAgent.id}
            onChange={(event) => handleSelect(event.target.value)}
            className="absolute top-2 right-3 z-20 h-9 max-w-[45%] rounded-md border bg-background px-2 md:hidden"
          >
            {agents.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agentDisplayName(agent)}
                {agent.id === agentTab.id ? " (main)" : ""}
              </option>
            ))}
          </select>
        )}
      </div>
      {agents.length > 1 && (
        <nav
          aria-label="Agents"
          className="hidden w-40 shrink-0 flex-col overflow-y-auto overscroll-contain border-l bg-popover/95 py-3 md:flex lg:w-48"
        >
          <div className="mb-2 rounded-t-md border-border border-b bg-muted/60 px-3 py-1.5 font-semibold text-foreground/80 text-xs uppercase tracking-wider">
            Agents
          </div>
          {agents.map((agent) => {
            const label = agentDisplayName(agent);
            const isMain = agent.id === agentTab.id;
            const showAgentType = Boolean(
              agent.title && agent.title !== agent.name,
            );
            const tooltip = isMain
              ? `${label} (main)`
              : showAgentType
                ? `${agent.title} (${agent.name})`
                : label;
            return (
              <button
                key={agent.id}
                onClick={() => handleSelect(agent.id)}
                className={`mx-1 flex items-center gap-2 rounded-sm px-3 py-1.5 text-left text-sm transition-colors ${
                  activeAgent.id === agent.id
                    ? "bg-accent font-semibold text-foreground"
                    : "text-foreground/70 hover:bg-muted/60 hover:text-foreground"
                }`}
                title={tooltip}
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate">{label}</div>
                  {showAgentType && (
                    <div className="truncate font-normal text-[11px] text-muted-foreground">
                      {agent.name}
                    </div>
                  )}
                </div>
                {isMain && (
                  <span className="shrink-0 text-[10px] text-muted-foreground">
                    main
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      )}
    </div>
  );
}
