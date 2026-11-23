import {
  type SessionState,
  WebSocketConnectionClosedError,
} from "@/components/darox-ui/websocket-chat-transport";

// ConnectionRecovery reports socket loss outside the thread. Passing it to
// assistant-ui can create a synthetic assistant message that survives as a branch.
export function getChatRuntimeError(
  error: Error | undefined,
): Error | undefined {
  return error instanceof WebSocketConnectionClosedError ? undefined : error;
}

type SnapshotTransport = {
  onState: (listener: (state: SessionState) => void) => () => void;
  onDisconnect: (listener: () => void) => () => void;
};

// This tracker belongs to one Chat, not one effect setup. StrictMode can
// replay an effect without replacing the Chat or its messages.
export function createChatSnapshotTracker(
  initialState: SessionState | null,
  chat: { readonly error: Error | undefined; clearError: () => void },
) {
  const started = new WeakSet<SessionState>();
  const applied = new WeakSet<SessionState>();

  return (
    transport: SnapshotTransport,
    {
      prepare,
      currentDrain,
      replaceHistory,
      setReady,
    }: {
      prepare: (state: SessionState) => void;
      currentDrain: () => Promise<void> | null;
      replaceHistory: (state: SessionState) => void;
      setReady: (ready: boolean) => void;
    },
  ) => {
    let latest: SessionState | null = null;
    const invalidate = () => {
      latest = null;
      setReady(false);
    };
    const offDisconnect = transport.onDisconnect(invalidate);
    const offState = transport.onState((state) => {
      if (state === latest) return;
      latest = state;
      if (applied.has(state)) {
        setReady(true);
        return;
      }
      setReady(false);
      if (!started.has(state)) {
        started.add(state);
        prepare(state);
      }

      const apply = () => {
        if (latest !== state || applied.has(state)) return;
        applied.add(state);
        // Check the raw snapshot, not the normalized history array that was
        // passed to Chat (duplicate ID repair can allocate a new array).
        if (state !== initialState) {
          replaceHistory(state);
          // The old SDK drain can report its disconnect after the new socket opens.
          if (chat.error instanceof WebSocketConnectionClosedError) {
            chat.clearError();
          }
        }
        setReady(true);
      };
      const drain = currentDrain();
      if (drain) void drain.then(apply, apply);
      else apply();
    });
    return () => {
      invalidate();
      offState();
      offDisconnect();
    };
  };
}

export function startChatConnection(
  transport: {
    waitForState: (signal: AbortSignal) => Promise<SessionState>;
    close: () => void;
  },
  onReady: (state: SessionState) => void,
  onError: (error: unknown) => void,
): () => void {
  let started = false;
  const controller = new AbortController();
  const { signal } = controller;
  // StrictMode probes the effect before yielding to this microtask. Do not
  // start a socket or add a state waiter from the discarded setup.
  queueMicrotask(() => {
    if (signal.aborted) return;
    started = true;
    void transport.waitForState(signal).then(
      (state) => {
        if (!signal.aborted) onReady(state);
      },
      (error: unknown) => {
        if (!signal.aborted) onError(error);
      },
    );
  });
  return () => {
    controller.abort();
    // The cache can stay alive for model subscriptions, but a new Chat must
    // get a new socket and fresh replay, not the old consumer's snapshot.
    if (started) transport.close();
  };
}
