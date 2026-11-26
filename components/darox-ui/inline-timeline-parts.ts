import type { UIMessage, UIMessageChunk } from "ai";

export type CompactionTrigger = "manual" | "token_threshold" | "tool_request";

export type InlineCompactionData = {
  event_id: string;
  trigger: CompactionTrigger;
  llm_context_id: string;
  timestamp: string;
};

export type InlineCommandData = {
  inputId: string;
  clientMessageId?: string;
  command: unknown;
  status: string;
  output?: string;
  error?: string;
};

export type CommandDataPart = {
  type: "data-command";
  id: string;
  data: InlineCommandData;
};

export type CompactionDataPart = {
  type: "data-compaction";
  id: string;
  data: InlineCompactionData;
};

export type InlineTimelineDataPart = CommandDataPart | CompactionDataPart;

export type CompactionState = {
  type: "compaction";
} & InlineCompactionData;

export type CommandState = {
  input_id: string;
  command: unknown;
  status: string;
  output?: string;
  error?: string;
};

export type StateTimelineEntry =
  | { type: "message"; message: UIMessage }
  | ({ type: "command" } & CommandState)
  | CompactionState;

export type CommandInputItem = InlineCommandData & {
  beforeMessageIndex: number;
};

export type CompactionMarkerItem = CompactionState & {
  beforeMessageIndex: number;
};

export type FoldedTimeline = {
  history: UIMessage[];
  commandInputs: CommandInputItem[];
  compactionMarkers: CompactionMarkerItem[];
};

export function isCompactionTrigger(
  value: unknown,
): value is CompactionTrigger {
  return (
    value === "manual" ||
    value === "token_threshold" ||
    value === "tool_request"
  );
}

export function parseCompactionState(
  frame: Record<string, unknown>,
): CompactionState | null {
  if (
    frame.type !== "compaction" ||
    typeof frame.event_id !== "string" ||
    !isCompactionTrigger(frame.trigger) ||
    typeof frame.llm_context_id !== "string" ||
    typeof frame.timestamp !== "string"
  ) {
    return null;
  }
  return {
    type: "compaction",
    event_id: frame.event_id,
    trigger: frame.trigger,
    llm_context_id: frame.llm_context_id,
    timestamp: frame.timestamp,
  };
}

export function createCommandDataPart(
  data: InlineCommandData,
): CommandDataPart {
  return {
    type: "data-command",
    id: data.inputId,
    data,
  };
}

export function createCompactionDataPart(
  data: InlineCompactionData,
): CompactionDataPart {
  return {
    type: "data-compaction",
    id: data.event_id,
    data,
  };
}

export function isInlineDataChunk(chunk: UIMessageChunk): boolean {
  return chunk.type === "data-command" || chunk.type === "data-compaction";
}

function isCommandDataPart(
  part: UIMessage["parts"][number],
): part is CommandDataPart {
  return (
    part.type === "data-command" && "id" in part && typeof part.id === "string"
  );
}

function markerToDataPart(
  entry: Exclude<StateTimelineEntry, { type: "message" }>,
): InlineTimelineDataPart {
  if (entry.type === "command") {
    return createCommandDataPart({
      inputId: entry.input_id,
      command: entry.command,
      status: entry.status,
      output: entry.output,
      error: entry.error,
    });
  }
  return createCompactionDataPart({
    event_id: entry.event_id,
    trigger: entry.trigger,
    llm_context_id: entry.llm_context_id,
    timestamp: entry.timestamp,
  });
}

/**
 * Folds mid-reply command and compaction timeline entries into their containing
 * assistant UIMessage as `data-command` / `data-compaction` parts so they render
 * in chronological order. Boundary markers (before assistant output, between
 * turns, or trailing while idle) stay in top-level lists.
 */
export function foldStateTimeline(
  timeline: readonly StateTimelineEntry[],
  options: { busy?: boolean } = {},
): FoldedTimeline {
  const busy = options.busy === true;
  const history: UIMessage[] = [];
  const commandInputs: CommandInputItem[] = [];
  const compactionMarkers: CompactionMarkerItem[] = [];
  let pendingMarkers: Exclude<StateTimelineEntry, { type: "message" }>[] = [];

  const emitTopLevelMarker = (
    entry: Exclude<StateTimelineEntry, { type: "message" }>,
  ) => {
    const beforeMessageIndex = history.length;
    if (entry.type === "command") {
      commandInputs.push({
        inputId: entry.input_id,
        beforeMessageIndex,
        command: entry.command,
        status: entry.status,
        output: entry.output,
        error: entry.error,
      });
    } else {
      compactionMarkers.push({ ...entry, beforeMessageIndex });
    }
  };

  const flushPendingTopLevel = () => {
    for (const entry of pendingMarkers) {
      emitTopLevelMarker(entry);
    }
    pendingMarkers = [];
  };

  for (const entry of timeline) {
    if (entry.type === "message") {
      const last = history.at(-1);
      if (
        entry.message.role === "assistant" &&
        last?.role === "assistant" &&
        pendingMarkers.length > 0
      ) {
        history[history.length - 1] = {
          ...last,
          parts: [
            ...last.parts,
            ...pendingMarkers.map(markerToDataPart),
            ...entry.message.parts,
          ],
        };
        pendingMarkers = [];
      } else {
        flushPendingTopLevel();
        history.push(entry.message);
      }
      continue;
    }

    if (history.at(-1)?.role === "assistant") {
      pendingMarkers.push(entry);
    } else {
      emitTopLevelMarker(entry);
    }
  }

  if (pendingMarkers.length > 0) {
    const last = history.at(-1);
    if (busy && last?.role === "assistant") {
      // Mid-turn reconnect: fold trailing markers onto the active assistant
      // message so incoming live chunks append after them.
      history[history.length - 1] = {
        ...last,
        parts: [...last.parts, ...pendingMarkers.map(markerToDataPart)],
      };
      pendingMarkers = [];
    } else {
      flushPendingTopLevel();
    }
  }

  return { history, commandInputs, compactionMarkers };
}

/**
 * Updates an inline `data-command` part in place across message history when a
 * mid-reply command completes after its assistant segment has already sealed.
 */
export function updateInlineCommandInMessages(
  messages: UIMessage[],
  data: InlineCommandData,
): { messages: UIMessage[]; updated: boolean } {
  for (
    let messageIndex = messages.length - 1;
    messageIndex >= 0;
    messageIndex--
  ) {
    const message = messages[messageIndex];
    const partIndex = message.parts.findIndex(
      (part) => isCommandDataPart(part) && part.id === data.inputId,
    );
    if (partIndex === -1) continue;

    const existing = message.parts[partIndex] as CommandDataPart;
    const nextParts = [...message.parts];
    nextParts[partIndex] = createCommandDataPart({
      ...existing.data,
      ...data,
      clientMessageId: data.clientMessageId ?? existing.data.clientMessageId,
      command: data.command ?? existing.data.command,
    });
    const nextMessages = [...messages];
    nextMessages[messageIndex] = { ...message, parts: nextParts };
    return { messages: nextMessages, updated: true };
  }
  return { messages, updated: false };
}
