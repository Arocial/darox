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
