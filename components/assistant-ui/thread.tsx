import { InputKindNotification } from "@/components/darox-ui/input-kind-notification";
import { getMessageInputKind } from "@/components/darox-ui/message-input-kind";
import {
  ComposerAddAttachment,
  ComposerAttachments,
  UserMessageAttachments,
} from "@/components/assistant-ui/attachment";
import { MarkdownText } from "@/components/assistant-ui/markdown-text";
import {
  Reasoning,
  ReasoningContent,
  ReasoningRoot,
  ReasoningText,
  ReasoningTrigger,
} from "@/components/assistant-ui/reasoning";
import { ToolFallback } from "@/components/assistant-ui/tool-fallback";
import {
  ToolGroupContent,
  ToolGroupRoot,
  ToolGroupTrigger,
} from "@/components/assistant-ui/tool-group";
import { TooltipIconButton } from "@/components/assistant-ui/tooltip-icon-button";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { ThreadHistory, ThreadHistoryMessages } from "@/components/darox-ui/thread-history";
import { displayMessageBoundary } from "@/components/darox-ui/display-message-boundary";
import {
  ActionBarMorePrimitive,
  ActionBarPrimitive,
  AuiIf,
  type AssistantState,
  BranchPickerPrimitive,
  ComposerPrimitive,
  ErrorPrimitive,
  getExternalStoreMessages,
  groupPartByType,
  MessagePrimitive,
  SuggestionPrimitive,
  ThreadPrimitive,
  type ToolCallMessagePartComponent,
  useAuiState,
} from "@assistant-ui/react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CopyIcon,
  DownloadIcon,
  MicIcon,
  MoreHorizontalIcon,
  PencilIcon,
  RefreshCwIcon,
  SquareIcon,
} from "lucide-react";
import {
  createContext,
  useContext,
  useMemo,
  type ComponentType,
  type FC,
  type PropsWithChildren,
} from "react";
import { Composer } from "@/components/darox-ui/composer";
import { UserMessageText } from "@/components/darox-ui/user-message-text";
import { UserActionBar } from "@/components/darox-ui/user-action-bar";
import { CopyTextButton } from "@/components/darox-ui/copy-text-button";
import {
  usePendingUserMessages,
} from "@/components/darox-ui/chat-submit-context";
import type { PendingUserMessage } from "@/components/darox-ui/pending-user-messages";
import { CommandInputList } from "@/components/darox-ui/command-input-list";
import { CompactionMarkerList } from "@/components/darox-ui/compaction-marker-list";
import {
  CompactionMarkersContext,
  useCompactionMarkers,
} from "@/components/darox-ui/compaction-marker-context";
import {
  CommandInputsContext,
  useCommandInputs,
} from "@/components/darox-ui/command-input-context";
import {
  PreservedBusyIndicator,
  useChatConnection,
} from "@/components/darox-ui/connection-recovery";

export type ThreadGroupPart = MessagePrimitive.GroupedParts.GroupPart;

/**
 * Optional component overrides for the thread. `AssistantMessage` and
 * `Welcome` replace whole sections; the remaining slots override how the
 * assistant message renders tool calls and part groups. Tool UIs registered
 * by name (toolkit `render`, `useAssistantDataUI`) take precedence over
 * `ToolFallback`.
 */
export type ThreadComponents = {
  AssistantMessage?: ComponentType | undefined;
  Welcome?: ComponentType | undefined;
  ToolFallback?: ToolCallMessagePartComponent | undefined;
  ToolGroup?:
    | ComponentType<PropsWithChildren<{ group: ThreadGroupPart }>>
    | undefined;
  ReasoningGroup?:
    | ComponentType<PropsWithChildren<{ group: ThreadGroupPart }>>
    | undefined;
};

export type ThreadProps = {
  components?: ThreadComponents | undefined;
};

const EMPTY_COMPONENTS: ThreadComponents = {};

const ThreadComponentsContext =
  createContext<ThreadComponents>(EMPTY_COMPONENTS);

const isNewChatView = (s: AssistantState) => s.thread.messages.length === 0;

export const Thread: FC<ThreadProps> = ({ components = EMPTY_COMPONENTS }) => {
  const isEmpty = useAuiState(isNewChatView);
  const { preservedBusy } = useChatConnection();
  const { messages: pendingMessages } = usePendingUserMessages();
  const commands = useCommandInputs();
  const compactionMarkers = useCompactionMarkers();
  const messages = useAuiState((state) => state.thread.messages);
  const sourceCounts = useMemo(
    () => messages.map((message) => getExternalStoreMessages(message).length),
    [messages],
  );
  const displayedCommands = useMemo(
    () =>
      commands.map((command) => ({
        ...command,
        beforeMessageIndex: displayMessageBoundary(
          command.beforeMessageIndex,
          sourceCounts,
        ),
      })),
    [commands, sourceCounts],
  );
  const displayedCompactions = useMemo(
    () =>
      compactionMarkers.map((marker) => ({
        ...marker,
        beforeMessageIndex: displayMessageBoundary(
          marker.beforeMessageIndex,
          sourceCounts,
        ),
      })),
    [compactionMarkers, sourceCounts],
  );

  return (
    <ThreadComponentsContext.Provider value={components}>
      <CommandInputsContext.Provider value={displayedCommands}>
        <CompactionMarkersContext.Provider value={displayedCompactions}>
          <ThreadRoot
            isEmpty={
              isEmpty &&
              pendingMessages.length === 0 &&
              commands.length === 0 &&
              compactionMarkers.length === 0 &&
              !preservedBusy
            }
          />
        </CompactionMarkersContext.Provider>
      </CommandInputsContext.Provider>
    </ThreadComponentsContext.Provider>
  );
};

const ThreadRoot: FC<{ isEmpty: boolean }> = ({ isEmpty }) => {
  const { Welcome = ThreadWelcome } = useContext(ThreadComponentsContext);
  const messageCount = useAuiState((state) => state.thread.messages.length);

  return (
    <ThreadHistory>
      {({ viewport, readingHistory, onScroll, navigator }) => (
        <ThreadPrimitive.Root
          className="aui-root aui-thread-root bg-background @container relative flex h-full flex-col"
          style={{
            ["--thread-max-width" as string]: "54rem",
            ["--composer-bg" as string]:
              "color-mix(in oklab, var(--color-muted) 30%, var(--color-background))",
            ["--composer-radius" as string]: "1.5rem",
            ["--composer-padding" as string]: "8px",
          }}
        >
          {navigator}
          <ThreadPrimitive.Viewport
            ref={viewport}
            onScroll={onScroll}
            turnAnchor={readingHistory ? "bottom" : "top"}
            autoScroll={false}
            scrollToBottomOnRunStart={!readingHistory}
            data-slot="aui_thread-viewport"
            className="relative flex flex-1 flex-col overflow-x-auto overflow-y-scroll scroll-smooth"
          >
            <div
              className={cn(
                "mx-auto flex w-full max-w-(--thread-max-width) flex-1 flex-col px-4 pt-4",
                isEmpty && "justify-center",
              )}
            >
              {isEmpty && <Welcome />}

              <div
                data-slot="aui_message-group"
                className={cn(
                  "mb-14 flex flex-col gap-y-6 empty:hidden",
                  isEmpty && "hidden",
                )}
              >
                <ThreadHistoryMessages Message={ThreadMessage} />
                <CompactionMarkerList beforeMessageIndex={messageCount} />
                <CommandInputList beforeMessageIndex={messageCount} />
                <PendingUserMessages />
                <PreservedBusyIndicator />
              </div>

              <ThreadPrimitive.ViewportFooter
                className={cn(
                  "aui-thread-viewport-footer bg-background flex flex-col gap-4 overflow-visible pb-4 md:pb-6",
                  !isEmpty &&
                    "sticky bottom-0 mt-auto rounded-t-(--composer-radius)",
                )}
              >
                <ThreadScrollToBottom />
                <Composer />
                {isEmpty && (
                  <AuiIf condition={(s) => s.composer.isEmpty}>
                    <ThreadSuggestions />
                  </AuiIf>
                )}
              </ThreadPrimitive.ViewportFooter>
            </div>
          </ThreadPrimitive.Viewport>
        </ThreadPrimitive.Root>
      )}
    </ThreadHistory>
  );
};

const PendingUserMessages: FC = () => {
  const { messages, dismiss } = usePendingUserMessages();

  return messages.map((message) => (
    <PendingUserMessageBubble
      key={message.clientMessageId}
      pendingMessage={message}
      dismiss={dismiss}
    />
  ));
};

const PendingUserMessageBubble: FC<{
  pendingMessage: PendingUserMessage;
  dismiss: (clientMessageId: string) => void;
}> = ({ pendingMessage, dismiss }) => {
  const { message, clientMessageId, confirmationDeadline } = pendingMessage;
  const text = message.parts
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("");
  const files = message.parts.filter((part) => part.type === "file");

  return (
    <div
      data-slot="aui_pending-user-message-root"
      className="fade-in slide-in-from-bottom-1 animate-in grid auto-rows-auto grid-cols-[minmax(72px,1fr)_auto] content-start gap-y-2 px-2 duration-150 [&:where(>*)]:col-start-2"
      data-role="user"
    >
      {files.length > 0 && (
        <div className="col-start-2 flex max-w-[85%] flex-wrap justify-end gap-2 justify-self-end">
          {files.map((file, index) => (
            <a
              key={`${file.url}:${index}`}
              href={file.url}
              className="bg-muted text-muted-foreground max-w-48 truncate rounded-lg px-3 py-2 text-xs"
              download={file.filename}
            >
              {file.filename ?? "Attachment"}
            </a>
          ))}
        </div>
      )}
      {text && (
        <div className="col-start-2 min-w-0">
          <div className="bg-muted text-foreground rounded-xl px-4 py-2 wrap-break-word">
            <p className="whitespace-pre-wrap">{text}</p>
          </div>
        </div>
      )}
      <div className="text-muted-foreground col-start-2 flex min-h-5 items-center justify-end gap-1 pt-1 text-xs">
        <CopyTextButton text={text} className="aui-user-action-copy" />
        <span role="status">
          {confirmationDeadline === null
            ? "Delivery not confirmed"
            : "Waiting for confirmation…"}
        </span>
        {confirmationDeadline === null && (
          <button
            type="button"
            className="ml-1 underline underline-offset-2"
            onClick={() => dismiss(clientMessageId)}
          >
            Dismiss
          </button>
        )}
      </div>
    </div>
  );
};

const ThreadMessage: FC = () => {
  const { AssistantMessage: AssistantMessageComponent = AssistantMessage } =
    useContext(ThreadComponentsContext);
  const role = useAuiState((s) => s.message.role);
  const isEditing = useAuiState((s) => s.message.composer.isEditing);
  const inputKind = useAuiState((s) => getMessageInputKind(s.message.metadata));

  if (role === "user" && inputKind !== "user")
    return <InputKindNotification inputKind={inputKind} />;
  if (isEditing) return <EditComposer />;
  if (role === "user") return <UserMessage />;
  return <AssistantMessageComponent />;
};

const ThreadScrollToBottom: FC = () => {
  return (
    <ThreadPrimitive.ScrollToBottom asChild>
      <TooltipIconButton
        tooltip="Scroll to bottom"
        variant="outline"
        className="aui-thread-scroll-to-bottom dark:border-border dark:bg-background dark:hover:bg-accent absolute -top-12 z-10 self-center rounded-full p-4 disabled:invisible"
      >
        <ArrowDownIcon />
      </TooltipIconButton>
    </ThreadPrimitive.ScrollToBottom>
  );
};

const ThreadWelcome: FC = () => {
  return (
    <div className="aui-thread-welcome-root mb-6 flex flex-col items-center px-4 text-center">
      <h1 className="aui-thread-welcome-message-inner fade-in slide-in-from-bottom-1 animate-in fill-mode-both text-2xl font-semibold duration-200">
        How can I help you today?
      </h1>
    </div>
  );
};

const ThreadSuggestions: FC = () => {
  return (
    <div className="aui-thread-welcome-suggestions flex w-full flex-wrap items-center justify-center gap-2 px-4">
      <ThreadPrimitive.Suggestions>
        {() => <ThreadSuggestionItem />}
      </ThreadPrimitive.Suggestions>
    </div>
  );
};

const ThreadSuggestionItem: FC = () => {
  return (
    <div className="aui-thread-welcome-suggestion-display fade-in slide-in-from-bottom-2 animate-in fill-mode-both duration-200">
      <SuggestionPrimitive.Trigger send asChild>
        <Button
          variant="ghost"
          className="aui-thread-welcome-suggestion text-foreground hover:bg-muted border-border/60 h-auto gap-1.5 rounded-full border px-3.5 py-1.5 text-sm font-normal whitespace-nowrap transition-colors"
        >
          <SuggestionPrimitive.Title className="aui-thread-welcome-suggestion-text-1" />
          <SuggestionPrimitive.Description className="aui-thread-welcome-suggestion-text-2 empty:hidden" />
        </Button>
      </SuggestionPrimitive.Trigger>
    </div>
  );
};



const MessageError: FC = () => {
  return (
    <MessagePrimitive.Error>
      <ErrorPrimitive.Root className="aui-message-error-root border-destructive bg-destructive/10 text-destructive dark:bg-destructive/5 mt-2 rounded-md border p-3 text-sm dark:text-red-200">
        <ErrorPrimitive.Message className="aui-message-error-message line-clamp-2" />
      </ErrorPrimitive.Root>
    </MessagePrimitive.Error>
  );
};

const AssistantMessage: FC = () => {
  const {
    ToolFallback: ToolFallbackComponent = ToolFallback,
    ToolGroup,
    ReasoningGroup,
  } = useContext(ThreadComponentsContext);

  // reserves space for action bar and compensates with `-mb` for consistent msg spacing
  // keeps hovered action bar from shifting layout (autohide doesn't support absolute positioning well)
  // for pt-[n] use -mb-[n + 6] & min-h-[n + 6] to preserve compensation
  const ACTION_BAR_PT = "pt-1.5";
  const ACTION_BAR_HEIGHT = `-mb-7.5 min-h-7.5 ${ACTION_BAR_PT}`;

  return (
    <MessagePrimitive.Root
      data-slot="aui_assistant-message-root"
      data-role="assistant"
      className="fade-in slide-in-from-bottom-1 animate-in relative duration-150"
    >
      <div
        data-slot="aui_assistant-message-content"
        // [contain-intrinsic-size:auto_24px] fixes issue #4104, don't change without checking for regressions
        className="text-foreground px-2 leading-relaxed wrap-break-word [contain-intrinsic-size:auto_24px] [content-visibility:auto]"
      >
        <MessagePrimitive.GroupedParts
          groupBy={groupPartByType({
            reasoning: ["group-chainOfThought", "group-reasoning"],
            "tool-call": ["group-chainOfThought", "group-tool"],
            "standalone-tool-call": [],
          })}
        >
          {({ part, children }) => {
            switch (part.type) {
              case "group-chainOfThought":
                return <div data-slot="aui_chain-of-thought">{children}</div>;
              case "group-tool":
                if (ToolGroup) {
                  return <ToolGroup group={part}>{children}</ToolGroup>;
                }
                return (
                  <ToolGroupRoot variant="ghost">
                    <ToolGroupTrigger
                      count={part.indices.length}
                      active={part.status.type === "running"}
                    />
                    <ToolGroupContent>{children}</ToolGroupContent>
                  </ToolGroupRoot>
                );
              case "group-reasoning": {
                if (ReasoningGroup) {
                  return (
                    <ReasoningGroup group={part}>{children}</ReasoningGroup>
                  );
                }
                const running = part.status.type === "running";
                return (
                  <ReasoningRoot streaming={running}>
                    <ReasoningTrigger active={running} />
                    <ReasoningContent aria-busy={running}>
                      <ReasoningText>{children}</ReasoningText>
                    </ReasoningContent>
                  </ReasoningRoot>
                );
              }
              case "text":
                return <MarkdownText />;
              case "reasoning":
                return <Reasoning {...part} />;
              case "tool-call":
                return part.toolUI ?? <ToolFallbackComponent {...part} />;
              case "data":
                return part.dataRendererUI;
              case "indicator":
                return (
                  <span
                    data-slot="aui_assistant-message-indicator"
                    className="animate-pulse font-sans"
                    aria-label="Assistant is working"
                  >
                    {"●"}
                  </span>
                );
              default:
                return null;
            }
          }}
        </MessagePrimitive.GroupedParts>
        <MessageError />
      </div>

      <div
        data-slot="aui_assistant-message-footer"
        className={cn("ms-2 flex items-center", ACTION_BAR_HEIGHT)}
      >
        <BranchPicker />
        <AssistantActionBar />
      </div>
    </MessagePrimitive.Root>
  );
};

const AssistantActionBar: FC = () => {
  const { isConnected, lastKnownBusy, preservedBusy } = useChatConnection();
  const isLast = useAuiState((s) => s.message.isLast);
  if (isLast && (preservedBusy || (isConnected && lastKnownBusy))) {
    return null;
  }

  return (
    <ActionBarPrimitive.Root
      hideWhenRunning
      autohide="not-last"
      className="aui-assistant-action-bar-root text-muted-foreground animate-in fade-in col-start-3 row-start-2 -ms-1 flex gap-1 duration-200"
    >
      <ActionBarPrimitive.Copy asChild>
        <TooltipIconButton tooltip="Copy">
          <AuiIf condition={(s) => s.message.isCopied}>
            <CheckIcon className="animate-in zoom-in-50 fade-in duration-200 ease-out" />
          </AuiIf>
          <AuiIf condition={(s) => !s.message.isCopied}>
            <CopyIcon className="animate-in zoom-in-75 fade-in duration-150" />
          </AuiIf>
        </TooltipIconButton>
      </ActionBarPrimitive.Copy>
      <ActionBarPrimitive.Reload disabled={!isConnected} asChild>
        <TooltipIconButton
          tooltip={isConnected ? "Refresh" : "Unavailable while disconnected"}
        >
          <RefreshCwIcon />
        </TooltipIconButton>
      </ActionBarPrimitive.Reload>
      <ActionBarMorePrimitive.Root>
        <ActionBarMorePrimitive.Trigger asChild>
          <TooltipIconButton
            tooltip="More"
            className="data-[state=open]:bg-accent"
          >
            <MoreHorizontalIcon />
          </TooltipIconButton>
        </ActionBarMorePrimitive.Trigger>
        <ActionBarMorePrimitive.Content
          side="bottom"
          align="start"
          sideOffset={6}
          className="aui-action-bar-more-content bg-popover/95 text-popover-foreground data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=open]:animate-in data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=closed]:animate-out data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 z-50 min-w-[8rem] overflow-hidden rounded-xl border p-1.5 shadow-lg backdrop-blur-sm"
        >
          <ActionBarPrimitive.ExportMarkdown asChild>
            <ActionBarMorePrimitive.Item className="aui-action-bar-more-item hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm outline-none select-none">
              <DownloadIcon className="size-4" />
              Export as Markdown
            </ActionBarMorePrimitive.Item>
          </ActionBarPrimitive.ExportMarkdown>
        </ActionBarMorePrimitive.Content>
      </ActionBarMorePrimitive.Root>
    </ActionBarPrimitive.Root>
  );
};

const UserMessage: FC = () => {
  return (
    <MessagePrimitive.Root
      data-slot="aui_user-message-root"
      className="fade-in slide-in-from-bottom-1 animate-in grid auto-rows-auto grid-cols-[minmax(72px,1fr)_auto] content-start gap-y-2 px-2 duration-150 [contain-intrinsic-size:auto_60px] [content-visibility:auto] [&:where(>*)]:col-start-2"
      data-role="user"
    >
      <UserMessageAttachments />

      <div className="aui-user-message-content-wrapper col-start-2 min-w-0">
        <div className="aui-user-message-content bg-muted text-foreground rounded-xl px-4 py-2 wrap-break-word empty:hidden">
          <MessagePrimitive.Parts components={{ Text: UserMessageText }} />
        </div>
      </div>

      <div
        data-slot="aui_user-message-footer"
        className="relative z-10 col-start-2 -mt-2 flex min-h-7.5 items-center justify-end gap-1 pt-1.5"
      >
        <BranchPicker data-slot="aui_user-branch-picker" />
        <UserActionBar />
      </div>
    </MessagePrimitive.Root>
  );
};



const EditComposer: FC = () => {
  const { isConnected } = useChatConnection();
  return (
    <MessagePrimitive.Root
      data-slot="aui_edit-composer-wrapper"
      className="flex flex-col px-2"
    >
      <ComposerPrimitive.Root className="aui-edit-composer-root border-border/60 dark:border-muted-foreground/15 ms-auto flex w-full max-w-[85%] flex-col rounded-(--composer-radius) border bg-(--composer-bg) shadow-[0_4px_16px_-8px_rgba(0,0,0,0.08),0_1px_2px_rgba(0,0,0,0.04)] dark:shadow-none">
        <ComposerPrimitive.Input
          className="aui-edit-composer-input text-foreground min-h-14 w-full resize-none bg-transparent px-4 pt-3 pb-1 text-base outline-none"
          submitMode={isConnected ? "enter" : "none"}
          autoFocus
        />
        <div className="aui-edit-composer-footer mx-2.5 mb-2.5 flex items-center gap-1.5 self-end">
          <ComposerPrimitive.Cancel asChild>
            <Button
              variant="ghost"
              size="sm"
              className="h-8 rounded-full px-3.5"
            >
              Cancel
            </Button>
          </ComposerPrimitive.Cancel>
          <ComposerPrimitive.Send disabled={!isConnected} asChild>
            <Button size="sm" className="h-8 rounded-full px-3.5">
              Update
            </Button>
          </ComposerPrimitive.Send>
        </div>
      </ComposerPrimitive.Root>
    </MessagePrimitive.Root>
  );
};

const BranchPicker: FC<BranchPickerPrimitive.Root.Props> = ({
  className,
  ...rest
}) => {
  return (
    <BranchPickerPrimitive.Root
      hideWhenSingleBranch
      className={cn(
        "aui-branch-picker-root text-muted-foreground -ms-2 me-2 inline-flex items-center text-xs",
        className,
      )}
      {...rest}
    >
      <BranchPickerPrimitive.Previous asChild>
        <TooltipIconButton tooltip="Previous">
          <ChevronLeftIcon />
        </TooltipIconButton>
      </BranchPickerPrimitive.Previous>
      <span className="aui-branch-picker-state font-medium">
        <BranchPickerPrimitive.Number /> / <BranchPickerPrimitive.Count />
      </span>
      <BranchPickerPrimitive.Next asChild>
        <TooltipIconButton tooltip="Next">
          <ChevronRightIcon />
        </TooltipIconButton>
      </BranchPickerPrimitive.Next>
    </BranchPickerPrimitive.Root>
  );
};
