import type { ChatTransport, UIMessage, UIMessageChunk } from "ai";
import {
  type CommandDataPart,
  type CommandInputItem,
  type CommandState,
  type CompactionMarkerItem,
  type CompactionState,
  createCommandDataPart,
  createCompactionDataPart,
  foldStateTimeline,
  isInlineDataChunk,
  parseCompactionState,
  type StateTimelineEntry,
} from "@/components/darox-ui/inline-timeline-parts";
import { ticketedWsUrl } from "@/lib/api";
import { getBackendAuthToken } from "@/lib/backend-auth";
import { createUuid } from "@/lib/id";

type WsServerFrame =
  | {
      type: "state";
      history: StateTimelineEntry[];
      model: string | null;
      busy: boolean;
    }
  | ({ type: string } & Record<string, unknown>);

export type BackendCommand = {
  type: string;
  [key: string]: unknown;
};

export type CommandListener = (cmd: BackendCommand) => void;

export type SessionState = {
  timeline: StateTimelineEntry[];
  history: UIMessage[];
  commands: CommandState[];
  commandInputs: CommandInputItem[];
  compactionMarkers: CompactionMarkerItem[];
  model: string | null;
  busy: boolean;
};

export type { CommandState, CompactionState, StateTimelineEntry };

export type StateListener = (state: SessionState) => void;

export type AgentCommandResult = {
  status: string;
  output?: string;
  error?: string;
};

const STREAM_BATCH_INTERVAL_MS = 150;

type AssistantSegment = {
  type: "assistant";
  chunks: UIMessageChunk[];
  sealed: boolean;
  hasOutput: boolean;
  controller: ReadableStreamDefaultController<UIMessageChunk> | null;
};

type TimelineEntry =
  | AssistantSegment
  | { type: "user"; command: BackendCommand };

export const SESSION_UNLOADED_CLOSE_CODE = 4005;

export class WebSocketConnectionClosedError extends Error {
  constructor() {
    super("WebSocket connection closed");
    this.name = "WebSocketConnectionClosedError";
  }
}

export class WebSocketChatTransport<UI_MESSAGE extends UIMessage>
  implements ChatTransport<UI_MESSAGE>
{
  private url: string;
  private readonly token?: string;
  private ws: WebSocket | null = null;
  private openPromise: Promise<void> | null = null;
  private ticketRequest: AbortController | null = null;
  private closingPromise: Promise<void> | null = null;
  private connectionTimer: ReturnType<typeof setTimeout> | null = null;
  private rejectOpening: ((error: Error) => void) | null = null;
  private timeline: TimelineEntry[] = [];
  private timelineListeners = new Set<() => void>();
  private incomingSegment: AssistantSegment | null = null;
  private activeSegment: AssistantSegment | null = null;
  private inlineCommandSegments = new Map<string, AssistantSegment>();
  private inlineCommandClientIds = new Map<string, string>();
  private topLevelCommandIds = new Set<string>();
  private sdkReplyId: string | null = null;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private commandCompletions = new Map<
    string,
    {
      resolve: (result: AgentCommandResult) => void;
      reject: (error: Error) => void;
    }
  >();
  // Listeners for backend-initiated one-shot commands
  private commandListeners: Set<CommandListener> = new Set();
  private pendingCommands: BackendCommand[] = [];
  private stateListeners: Set<StateListener> = new Set();
  private modelListeners = new Set<(model: string | null) => void>();
  private latestState: SessionState | null = null;
  private disconnectListeners = new Set<(code: number) => void>();
  public replaced = false;
  private _unloaded = false;
  public get unloaded(): boolean {
    return this._unloaded;
  }
  public get connected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }
  public onDisconnect(listener: (code: number) => void): () => void {
    this.disconnectListeners.add(listener);
    return () => {
      this.disconnectListeners.delete(listener);
    };
  }
  private stateWaiters: Array<{
    resolve: (state: SessionState) => void;
    reject: (error: Error) => void;
  }> = [];

  constructor(options: { url: string; token?: string }) {
    this.url = options.url;
    this.token = options.token;
  }

  private async ensureOpen(signal?: AbortSignal): Promise<void> {
    if (this.closingPromise) {
      await this.closingPromise;
    }
    // An abandoned Chat can still be waiting for the prior socket to close.
    // Cancel just its attempt, without preventing another waiter from opening.
    if (signal?.aborted || this.unloaded)
      throw new WebSocketConnectionClosedError();
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      return;
    }
    if (this.openPromise) return this.openPromise;

    this.openPromise = new Promise<void>((resolve, reject) => {
      this.rejectOpening = reject;
      const onError = (error: unknown) => {
        if (this.rejectOpening !== reject) return;
        this.ticketRequest = null;
        this.rejectOpening = null;
        this.openPromise = null;
        reject(error);
      };
      const connect = (url: string) => {
        if (this.rejectOpening !== reject) return;
        this.ticketRequest = null;
        let ws: WebSocket;
        try {
          ws = new WebSocket(url);
        } catch (error) {
          // Defer cleanup until the promise has been assigned.
          queueMicrotask(() => onError(error));
          return;
        }
        this.latestState = null;
        this.replaced = false;
        this.ws = ws;
        this.connectionTimer = setTimeout(() => {
          reject(new Error("WebSocket connection timed out"));
          ws.close();
        }, 10000);
        ws.onopen = () => {
          this.rejectOpening = null;
          if (this.connectionTimer) clearTimeout(this.connectionTimer);
          this.connectionTimer = null;
          resolve();
        };
        ws.onerror = () => {
          // onclose will follow — let it handle reject + cleanup
        };
        ws.onclose = (event) => {
          this._unloaded = event.code === SESSION_UNLOADED_CLOSE_CODE;
          this.rejectOpening = null;
          if (this.connectionTimer) clearTimeout(this.connectionTimer);
          this.connectionTimer = null;
          const wasOpening = this.openPromise;
          this.ws = null;
          this.openPromise = null;
          const error = new WebSocketConnectionClosedError();
          if (wasOpening) reject(error);
          for (const waiter of this.stateWaiters.splice(0))
            waiter.reject(error);
          this.commandCompletions.forEach((completion) => {
            completion.reject(error);
          });
          this.commandCompletions.clear();
          this.latestState = null;
          this.pendingCommands = [];
          this.resetTimeline(error);
          this.replaced = event.code === 4000;
          this.disconnectListeners.forEach((listener) => {
            listener(event.code);
          });
        };
        ws.onmessage = (ev) => this.handleMessage(ev.data);
      };
      if (this.token) {
        const controller = new AbortController();
        this.ticketRequest = controller;
        void ticketedWsUrl(this.url, this.token, controller.signal).then(
          connect,
          onError,
        );
      } else {
        connect(this.url);
      }
    });
    return this.openPromise;
  }

  public onCommand(listener: CommandListener): () => void {
    this.commandListeners.add(listener);
    for (const command of this.pendingCommands.splice(0)) listener(command);
    return () => {
      this.commandListeners.delete(listener);
    };
  }

  public onState(listener: StateListener): () => void {
    this.stateListeners.add(listener);
    if (this.latestState) listener(this.latestState);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  public onModel(listener: (model: string | null) => void): () => void {
    this.modelListeners.add(listener);
    if (this.latestState) listener(this.latestState.model);
    return () => {
      this.modelListeners.delete(listener);
    };
  }

  public async waitForState(signal?: AbortSignal): Promise<SessionState> {
    await this.ensureOpen(signal);
    if (signal?.aborted) throw new WebSocketConnectionClosedError();
    if (this.latestState) return this.latestState;
    return new Promise<SessionState>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.stateWaiters = this.stateWaiters.filter(
          (entry) => entry !== waiter,
        );
        reject(new Error("Session state timed out"));
      }, 10000);
      const waiter = {
        resolve: (state: SessionState) => {
          clearTimeout(timer);
          resolve(state);
        },
        reject: (error: Error) => {
          clearTimeout(timer);
          reject(error);
        },
      };
      this.stateWaiters.push(waiter);
    });
  }

  public onTimelineReady(listener: () => void): () => void {
    this.timelineListeners.add(listener);
    if (this.hasTimelineEntries) listener();
    return () => {
      this.timelineListeners.delete(listener);
    };
  }

  public get hasTimelineEntries(): boolean {
    return !this.activeSegment && this.timeline.length > 0;
  }

  public takeUserBoundary(): BackendCommand | undefined {
    const next = this.timeline[0];
    if (this.activeSegment || next?.type !== "user") return;
    this.timeline.shift();
    return next.command;
  }

  private notifyTimelineReady() {
    this.timelineListeners.forEach((listener) => {
      listener();
    });
  }

  private newSegment(hasOutput = false): AssistantSegment {
    const segment: AssistantSegment = {
      type: "assistant",
      chunks: [],
      sealed: false,
      hasOutput,
      controller: null,
    };
    this.incomingSegment = segment;
    this.timeline.push(segment);
    return segment;
  }

  private enqueue(chunk: UIMessageChunk) {
    const fresh = this.incomingSegment === null;
    const segment = this.incomingSegment ?? this.newSegment();
    if (!isInlineDataChunk(chunk)) {
      segment.hasOutput = true;
    }
    const previous = segment.chunks.at(-1);
    if (
      previous &&
      (chunk.type === "text-delta" || chunk.type === "reasoning-delta") &&
      previous.type === chunk.type &&
      previous.id === chunk.id
    ) {
      previous.delta += chunk.delta;
      previous.providerMetadata =
        chunk.providerMetadata ?? previous.providerMetadata;
    } else if (
      previous?.type === "tool-input-delta" &&
      chunk.type === "tool-input-delta" &&
      previous.toolCallId === chunk.toolCallId
    ) {
      previous.inputTextDelta += chunk.inputTextDelta;
    } else if (
      chunk.type === "data-command" &&
      "id" in chunk &&
      typeof chunk.id === "string"
    ) {
      const existingIndex = segment.chunks.findIndex(
        (candidate) =>
          candidate.type === "data-command" &&
          "id" in candidate &&
          candidate.id === chunk.id,
      );
      if (existingIndex === -1) segment.chunks.push(chunk);
      else segment.chunks[existingIndex] = chunk;
    } else {
      segment.chunks.push(chunk);
    }

    if (segment.controller && !this.flushTimer) {
      this.flushTimer = setTimeout(
        () => this.flushSegment(segment),
        STREAM_BATCH_INTERVAL_MS,
      );
    }
    // Standalone notifications can arrive outside a retained turn.
    if (
      chunk.type === "error" ||
      (this.latestState?.busy === false &&
        (chunk.type === "text-end" || chunk.type === "finish"))
    ) {
      this.sealSegment();
    }
    if (fresh) this.notifyTimelineReady();
  }

  private updateUnclaimedInlineCommand(
    segment: AssistantSegment,
    chunk: CommandDataPart,
  ): boolean {
    if (segment.controller || !this.timeline.includes(segment)) return false;
    const existingIndex = segment.chunks.findIndex(
      (candidate) =>
        candidate.type === "data-command" &&
        "id" in candidate &&
        candidate.id === chunk.id,
    );
    if (existingIndex === -1) return false;
    segment.chunks[existingIndex] = chunk;
    return true;
  }

  private dispatchCommand(command: BackendCommand) {
    if (this.commandListeners.size === 0) {
      this.pendingCommands.push(command);
      return;
    }
    this.commandListeners.forEach((listener) => {
      listener(command);
    });
  }

  private clearFlushTimer() {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
  }

  private flushSegment(segment: AssistantSegment) {
    if (!segment.controller) return;
    this.clearFlushTimer();
    for (const chunk of segment.chunks.splice(0)) {
      segment.controller.enqueue(chunk);
    }
  }

  private sealSegment() {
    const segment = this.incomingSegment;
    if (!segment) return;
    this.incomingSegment = null;
    segment.sealed = true;
    // An unclaimed waiting segment has nothing to replay across a boundary.
    if (!segment.controller && segment.chunks.length === 0) {
      this.timeline.pop();
      return;
    }
    this.flushSegment(segment);
    if (segment.controller) {
      segment.controller.close();
      segment.controller = null;
      this.activeSegment = null;
      if (this.hasTimelineEntries) this.notifyTimelineReady();
    }
  }

  private claimSegment(): ReadableStream<UIMessageChunk> | null {
    const segment = this.timeline[0];
    if (this.activeSegment || segment?.type !== "assistant") return null;
    this.timeline.shift();
    return new ReadableStream<UIMessageChunk>({
      start: (controller) => {
        this.activeSegment = segment;
        segment.controller = controller;
        this.flushSegment(segment);
        if (segment.sealed) {
          controller.close();
          segment.controller = null;
          this.activeSegment = null;
        }
      },
      cancel: () => {
        if (this.activeSegment !== segment) return;
        segment.controller = null;
        this.activeSegment = null;
        // A new SDK reader cannot resume a partially consumed part.
        this.resetTimeline();
        this.latestState = null;
        this.ws?.close();
      },
    });
  }

  private resetTimeline(error?: Error) {
    this.clearFlushTimer();
    const segment = this.activeSegment;
    this.activeSegment = null;
    this.incomingSegment = null;
    this.inlineCommandSegments.clear();
    this.inlineCommandClientIds.clear();
    this.topLevelCommandIds.clear();
    this.timeline = [];
    this.sdkReplyId = null;
    if (segment?.controller) {
      if (error) segment.controller.error(error);
      else segment.controller.close();
      segment.controller = null;
    }
  }

  private handleMessage(raw: unknown) {
    if (typeof raw !== "string") return;
    let msg: WsServerFrame;
    try {
      msg = JSON.parse(raw) as WsServerFrame;
    } catch {
      return;
    }
    if (!msg || typeof msg !== "object" || typeof msg.type !== "string") return;

    if (msg.type.startsWith("cmd-") || msg.type === "compaction") {
      const command = msg as BackendCommand;
      if (msg.type === "cmd-client-input") {
        const clientMessageId = command.client_message_id;
        const inputId = command.input_id;
        if (
          typeof clientMessageId === "string" &&
          typeof inputId === "string"
        ) {
          const completion = this.commandCompletions.get(clientMessageId);
          if (completion) {
            this.commandCompletions.delete(clientMessageId);
            this.commandCompletions.set(inputId, completion);
          }
        }
      } else if (msg.type === "cmd-command-completed") {
        const input = command.input as { input_id?: unknown } | undefined;
        const inputId = input?.input_id;
        if (typeof inputId === "string") {
          const completion = this.commandCompletions.get(inputId);
          if (completion) {
            this.commandCompletions.delete(inputId);
            completion.resolve({
              status:
                typeof command.status === "string" ? command.status : "error",
              output:
                typeof command.output === "string" ? command.output : undefined,
              error:
                typeof command.error === "string" ? command.error : undefined,
            });
          }
        }
      }
      if (msg.type === "cmd-turn-state" && this.latestState) {
        this.latestState.busy = command.busy === true;
        if (!this.latestState.busy) {
          this.sealSegment();
        } else if (!this.incomingSegment) {
          this.newSegment();
          this.notifyTimelineReady();
        }
      } else if (msg.type === "cmd-client-input") {
        const payload = command.payload as
          | { type?: unknown; status?: unknown; command?: unknown }
          | undefined;
        if (payload?.type === "message" && payload.status === "started") {
          // Edit/reload use sendMessages; the SDK already inserted that user message.
          if (
            this.sdkReplyId !== null &&
            command.client_message_id === this.sdkReplyId
          ) {
            this.sdkReplyId = null;
            return;
          }
          this.sealSegment();
          this.timeline.push({ type: "user", command });
          // Let the SDK wait for output only after it has inserted this input.
          if (this.latestState?.busy) this.newSegment();
          this.notifyTimelineReady();
        } else if (
          payload?.type === "command" &&
          payload.status === "accepted" &&
          typeof command.input_id === "string"
        ) {
          const inputId = command.input_id;
          const clientMessageId =
            typeof command.client_message_id === "string"
              ? command.client_message_id
              : undefined;
          if (this.incomingSegment?.hasOutput) {
            this.inlineCommandSegments.set(inputId, this.incomingSegment);
            if (clientMessageId !== undefined) {
              this.inlineCommandClientIds.set(inputId, clientMessageId);
            }
            this.enqueue(
              createCommandDataPart({
                inputId,
                clientMessageId,
                command: payload.command,
                status: "accepted",
              }),
            );
            this.dispatchCommand({ ...command, inline: true });
            return;
          }
          this.topLevelCommandIds.add(inputId);
        }
      } else if (msg.type === "cmd-command-completed") {
        const input = command.input as
          | { input_id?: unknown; payload?: { command?: unknown } }
          | undefined;
        const inputId = input?.input_id;
        if (typeof inputId === "string") {
          const inlineSegment = this.inlineCommandSegments.get(inputId);
          const clientMessageId = this.inlineCommandClientIds.get(inputId);
          const completedData = {
            inputId,
            clientMessageId,
            command: input?.payload?.command,
            status:
              typeof command.status === "string" ? command.status : "error",
            output:
              typeof command.output === "string" ? command.output : undefined,
            error:
              typeof command.error === "string" ? command.error : undefined,
          };
          if (inlineSegment) {
            this.inlineCommandSegments.delete(inputId);
            this.inlineCommandClientIds.delete(inputId);
            const chunk = createCommandDataPart(completedData);
            if (inlineSegment === this.incomingSegment) {
              this.enqueue(chunk);
              this.dispatchCommand({ ...command, inline: true });
              return;
            }
            if (this.updateUnclaimedInlineCommand(inlineSegment, chunk)) {
              this.dispatchCommand({ ...command, inline: true });
              return;
            }
            this.dispatchCommand({ ...command, inlineUpdate: true });
            return;
          }
          if (this.topLevelCommandIds.has(inputId)) {
            this.topLevelCommandIds.delete(inputId);
          } else if (this.incomingSegment?.hasOutput) {
            this.enqueue(createCommandDataPart(completedData));
            this.dispatchCommand({ ...command, inline: true });
            return;
          }
        }
      } else if (msg.type === "compaction") {
        const compaction = parseCompactionState(command);
        if (compaction && this.incomingSegment?.hasOutput) {
          this.enqueue(
            createCompactionDataPart({
              event_id: compaction.event_id,
              trigger: compaction.trigger,
              llm_context_id: compaction.llm_context_id,
              timestamp: compaction.timestamp,
            }),
          );
          this.dispatchCommand({ ...command, inline: true });
          return;
        }
      }
      this.dispatchCommand(command);
      return;
    }

    switch (msg.type) {
      case "state": {
        const frame = msg as {
          history?: unknown;
          model?: unknown;
          busy?: unknown;
        };
        const timeline = Array.isArray(frame.history)
          ? (frame.history as StateTimelineEntry[])
          : [];
        const busy = frame.busy === true;
        const folded = foldStateTimeline(timeline, { busy });
        const state: SessionState = {
          timeline,
          history: folded.history,
          commands: timeline.filter(
            (
              entry,
            ): entry is Extract<StateTimelineEntry, { type: "command" }> =>
              entry.type === "command",
          ),
          commandInputs: folded.commandInputs,
          compactionMarkers: folded.compactionMarkers,
          model: typeof frame.model === "string" ? frame.model : null,
          busy,
        };
        this.resetTimeline();
        this.pendingCommands = [];
        this.latestState = state;
        if (state.busy) {
          this.newSegment(state.history.at(-1)?.role === "assistant");
        }
        this.modelListeners.forEach((listener) => {
          listener(state.model);
        });
        for (const waiter of this.stateWaiters.splice(0)) waiter.resolve(state);
        this.stateListeners.forEach((listener) => {
          listener(state);
        });
        return;
      }
      default: {
        const chunk = msg as UIMessageChunk;
        this.enqueue(chunk);
        return;
      }
    }
  }

  private extractReply(messages: UI_MESSAGE[]): UI_MESSAGE {
    const lastUser = [...messages].reverse().find((m) => m.role === "user");
    if (!lastUser) {
      throw new Error("No user message to send");
    }
    return lastUser;
  }

  sendMessages: ChatTransport<UI_MESSAGE>["sendMessages"] = async (options) => {
    const reply = this.extractReply(options.messages);
    const state = this.requireConnectedState();
    if (state.busy || this.activeSegment || this.timeline.length) {
      throw new Error("Cannot edit or retry while an answer is being read");
    }
    const clientMessageId = createUuid();
    const metadata = reply.metadata as
      | { custom?: Record<string, unknown> }
      | undefined;
    const request = {
      ...reply,
      metadata: {
        ...metadata,
        custom: {
          ...metadata?.custom,
          chatInputEventResult: { client_message_id: clientMessageId },
        },
      },
    };
    this.newSegment();
    const stream = this.claimSegment()!;
    this.sdkReplyId = clientMessageId;
    try {
      this.ws!.send(JSON.stringify({ reply: request }));
    } catch (err) {
      this.resetTimeline(err instanceof Error ? err : new Error(String(err)));
    }

    return stream;
  };

  /** Cancel the backend turn without interrupting its final output delivery. */
  public cancelTurn(): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error("Cannot stop generation while disconnected");
    }
    this.ws.send(JSON.stringify({ cancel: true }));
  }

  private requireConnectedState(): SessionState {
    if (!this.connected || !this.latestState)
      throw new WebSocketConnectionClosedError();
    return this.latestState;
  }

  /** Send input; the caller owns optimistic timeline insertion and rollback. */
  public async sendUserInput(reply: UI_MESSAGE): Promise<void> {
    this.requireConnectedState();
    this.ws!.send(JSON.stringify({ reply }));
  }

  /**
   * Send a structured command (slash-equivalent) without going through the
   * LLM. The acceptance frame maps the local client id to the backend input id,
   * which then correlates the completion frame.
   */
  async sendCommand(event: {
    type: string;
    [key: string]: unknown;
  }): Promise<AgentCommandResult> {
    this.requireConnectedState();
    const clientMessageId = createUuid();
    const completionPromise = new Promise<AgentCommandResult>(
      (resolve, reject) => {
        this.commandCompletions.set(clientMessageId, { resolve, reject });
      },
    );
    try {
      this.ws!.send(
        JSON.stringify({ command: event, client_message_id: clientMessageId }),
      );
    } catch (err) {
      this.commandCompletions.delete(clientMessageId);
      throw err instanceof Error ? err : new Error(String(err));
    }
    const result = await completionPromise;
    if (
      result.status === "handled" &&
      event.type === "SetModelEvent" &&
      typeof event.model_ref === "string" &&
      this.latestState
    ) {
      // Model-only changes must not replay a stale chat history snapshot.
      const model = event.model_ref;
      this.latestState.model = model;
      this.modelListeners.forEach((listener) => {
        listener(model);
      });
    }
    return result;
  }

  reconnectToStream: ChatTransport<UI_MESSAGE>["reconnectToStream"] =
    async () => {
      if (!this.connected || !this.latestState) return null;
      return this.claimSegment();
    };

  close() {
    this.ticketRequest?.abort();
    this.ticketRequest = null;
    const error = new WebSocketConnectionClosedError();
    this.rejectOpening?.(error);
    this.rejectOpening = null;
    for (const waiter of this.stateWaiters.splice(0)) waiter.reject(error);
    this.commandCompletions.forEach((completion) => {
      completion.reject(error);
    });
    this.commandCompletions.clear();
    this.latestState = null;
    if (this.connectionTimer) clearTimeout(this.connectionTimer);
    this.connectionTimer = null;
    const ws = this.ws;
    this.ws = null;
    this.openPromise = null;
    this.resetTimeline();
    this.pendingCommands = [];

    if (!ws) return;

    if (ws.readyState === WebSocket.CLOSED) {
      this.closingPromise = null;
      return;
    }

    // Detach the handlers bound to `this` — a late onclose firing after a
    // new socket has been created would otherwise null out the new ws and
    // fail the new controller.
    ws.onopen = null;
    ws.onerror = null;
    ws.onmessage = null;
    const closing = new Promise<void>((resolve) => {
      ws.onclose = () => {
        ws.onclose = null;
        if (this.closingPromise === closing) this.closingPromise = null;
        resolve();
      };
    });
    this.closingPromise = closing;
    try {
      ws.close();
    } catch {}
  }
}

import { sessionApiUrl } from "@/lib/session-url";
import type { StreamMode } from "@/components/darox-ui/stream-mode-store";

export function httpBaseToWsUrl(
  apiBase: string,
  sessionPath: string,
  streamMode: StreamMode,
): string {
  const wsBase = apiBase.replace(/^http:/i, "ws:").replace(/^https:/i, "wss:");
  const url = new URL(sessionApiUrl(wsBase, sessionPath, "ws"));
  url.searchParams.set("stream_mode", streamMode);
  return url.toString();
}

// Module-level cache keyed by URL and connection identity (never credentials). It enforces the backend's one-WebSocket-per
// session-node contract and lets StrictMode's unmount→remount reuse the same
// connection instead of needlessly replacing it.
type CacheEntry = {
  transport: WebSocketChatTransport<UIMessage>;
  refs: number;
  closeTimer: ReturnType<typeof setTimeout> | null;
};
const transportCache = new Map<string, CacheEntry>();
const CLOSE_DELAY_MS = 200;

export function acquireTransport(
  url: string,
  identity: string,
): WebSocketChatTransport<UIMessage> {
  const key = JSON.stringify([url, identity]);
  let entry = transportCache.get(key);
  if (!entry) {
    entry = {
      transport: new WebSocketChatTransport<UIMessage>({
        url,
        token: getBackendAuthToken(url),
      }),
      refs: 0,
      closeTimer: null,
    };
    transportCache.set(key, entry);
  }
  if (entry.closeTimer) {
    clearTimeout(entry.closeTimer);
    entry.closeTimer = null;
  }
  entry.refs += 1;
  return entry.transport;
}

export function releaseTransport(url: string, identity: string): void {
  const key = JSON.stringify([url, identity]);
  const entry = transportCache.get(key);
  if (!entry) return;
  entry.refs -= 1;
  if (entry.refs > 0) return;
  // Keep this instance terminal, but a newly opened tab may use a new one.
  if (entry.transport.unloaded) {
    entry.transport.close();
    transportCache.delete(key);
    return;
  }
  entry.closeTimer = setTimeout(() => {
    entry.transport.close();
    transportCache.delete(key);
  }, CLOSE_DELAY_MS);
}
