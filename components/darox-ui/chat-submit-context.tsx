"use client";

import { createContext, useContext } from "react";
import type { UIMessage } from "ai";
import type { PendingUserMessage } from "./pending-user-messages";

export type SubmitUserMessage = (message: UIMessage) => Promise<void>;

export const ChatSubmitContext = createContext<SubmitUserMessage | null>(null);
type PendingUserMessages = {
  messages: PendingUserMessage[];
  dismiss: (clientMessageId: string) => void;
};

export const PendingUserMessagesContext = createContext<PendingUserMessages>({
  messages: [],
  dismiss: () => {},
});

export function useChatSubmit(): SubmitUserMessage {
  const submit = useContext(ChatSubmitContext);
  if (!submit) throw new Error("ChatSubmitContext is not available");
  return submit;
}

export function usePendingUserMessages(): PendingUserMessages {
  return useContext(PendingUserMessagesContext);
}
