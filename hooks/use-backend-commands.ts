import { useEffect, useRef } from "react";
import type { UIMessage } from "ai";
import type {
  BackendCommand,
  WebSocketChatTransport,
} from "@/components/darox-ui/websocket-chat-transport";

export function useBackendCommands(
  transport: Pick<WebSocketChatTransport<UIMessage>, "onCommand">,
  onCommand: (cmd: BackendCommand) => void,
) {
  const onCommandRef = useRef(onCommand);

  useEffect(() => {
    onCommandRef.current = onCommand;
  }, [onCommand]);

  useEffect(
    () => transport.onCommand((cmd) => onCommandRef.current(cmd)),
    [transport],
  );
}
