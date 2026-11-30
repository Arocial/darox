import type { UIMessage } from "ai";

export const USER_INPUT_CONFIRMATION_TIMEOUT_MS = 60_000;

export type PendingUserMessage = {
  clientMessageId: string;
  message: UIMessage;
  confirmationDeadline: number | null;
};

type PendingUserMessageAction =
  | { type: "submit"; item: PendingUserMessage }
  | { type: "remove"; clientMessageId: string }
  | { type: "unconfirm"; through?: number };

export function updatePendingUserMessages(
  current: PendingUserMessage[],
  action: PendingUserMessageAction,
): PendingUserMessage[] {
  switch (action.type) {
    case "submit":
      return [...current, action.item];
    case "remove": {
      const next = current.filter(
        (item) => item.clientMessageId !== action.clientMessageId,
      );
      return next.length === current.length ? current : next;
    }
    case "unconfirm": {
      let changed = false;
      const next = current.map((item) => {
        if (
          item.confirmationDeadline === null ||
          (action.through !== undefined &&
            item.confirmationDeadline > action.through)
        )
          return item;
        changed = true;
        return { ...item, confirmationDeadline: null };
      });
      return changed ? next : current;
    }
  }
}
