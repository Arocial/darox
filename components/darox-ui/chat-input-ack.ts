import type { UIMessage } from "ai";
import type { BackendCommand } from "./websocket-chat-transport";

export function getStartedUserMessage(
  cmd: BackendCommand,
): UIMessage | undefined {
  if (cmd.type !== "cmd-client-input") return;
  const payload = cmd.payload as
    | { type?: unknown; status?: unknown; message?: unknown }
    | undefined;
  if (payload?.type !== "message" || payload.status !== "started") return;
  const message = payload.message as UIMessage | undefined;
  if (message?.role === "user" && typeof message.id === "string")
    return message;
}

export function getUserInputId(message: UIMessage): string | undefined {
  if (message.role !== "user") return undefined;
  const metadata = message.metadata as
    | { custom?: { user_input_id?: unknown } }
    | undefined;
  const userInputId = metadata?.custom?.user_input_id;
  return typeof userInputId === "string" ? userInputId : undefined;
}

export function getStartedUserEcho(cmd: BackendCommand): UIMessage | undefined {
  const message = getStartedUserMessage(cmd);
  if (!message || typeof cmd.client_message_id !== "string") return message;
  const metadata = message.metadata as
    | { custom?: Record<string, unknown> }
    | undefined;
  return {
    ...message,
    // Older servers can reuse a message ID for several inputs in one turn.
    id:
      getUserInputId(message) === message.id
        ? message.id
        : cmd.client_message_id,
    metadata: {
      ...metadata,
      custom: {
        ...metadata?.custom,
        chatInputEventResult: { client_message_id: cmd.client_message_id },
      },
    },
  };
}

export function getAcknowledgedInputClientId(
  cmd: BackendCommand,
): string | undefined {
  if (
    cmd.type !== "cmd-client-input" ||
    typeof cmd.client_message_id !== "string"
  )
    return;
  const payload = cmd.payload as
    | { type?: unknown; status?: unknown }
    | undefined;
  if (
    getStartedUserMessage(cmd) ||
    (payload?.type === "command" &&
      payload.status === "accepted" &&
      typeof cmd.input_id === "string")
  ) {
    return cmd.client_message_id;
  }
}
