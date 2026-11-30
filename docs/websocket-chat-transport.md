# WebSocket Chat Transport

`components/darox-ui/websocket-chat-transport.ts` implements an AI SDK
`ChatTransport` over the backend's session-node WebSocket endpoint:

```text
/api/sessions/{root_session_id}/nodes/{target_session_id}/ws?stream_mode={full|concise}
```

`full` streams the complete event sequence. `concise` retains user input,
state, and completed output while omitting intermediate model and tool events.

The connection carries Vercel AI SDK chunks, application commands, session
state, replies, cancellation, and structured commands.

## State bootstrap and recovery

The backend sends a `state` frame first when a connection is established. It
contains one ordered discriminated history of UI messages, completed commands,
and compaction markers, plus the selected model and the retained turn's current
`busy` state. The backend then replays events emitted since that snapshot before
streaming live events.

`waitForState()` replaces the former HTTP `/state` request. The agent panel uses
its history to initialize `useChat`, while `ModelPill` subscribes through
`onModel()` for the model. Later `state` frames refresh both consumers after the
runtime commits a new snapshot. Successful `SetModelEvent` commands also update
the cached model and notify model subscribers without replaying chat history,
so remounting the selector restores the selected model instead of a stale snapshot.

Replay can begin before React installs the AI SDK stream controller or timeline
listener. The transport therefore buffers UI chunks, `cmd-*` frames, and live
compaction markers until their consumers attach. A new `state` frame resets
those pending buffers because it establishes a newer recovery boundary.

## Frame mapping

| Server frame | Handling |
| --- | --- |
| `state` | Cache and publish committed history/model/busy state; render commands and compaction markers outside the AI SDK message list |
| Vercel AI SDK chunks | Forward to the active AI SDK stream, or buffer until it attaches |
| `cmd-*` | Dispatch to backend-command listeners, or buffer until they attach |
| `compaction` | Dispatch a live compaction marker outside the AI SDK stream |
| `cmd-client-input` with a started message payload | Establish the canonical user-message timeline boundary: flush the preceding assistant segment, append the echoed user turn, and attach a fresh AI SDK sink for later output |
| `cmd-client-input` with an accepted command payload | Move pending input into the separate command view without touching the AI SDK stream |
| `cmd-command-completed` | Update the matching command by `input_id` and resolve callers waiting for its result |
| `cmd-turn-state` | Start/end the retained turn's reading epoch and publish busy/idle state for title and completion UI |

Client frames are `{ "reply": <UIMessage> }`, `{ "cancel": true }`, or
`{ "command": <event> }`. The transport no longer sends `{ "resume": true }`;
opening the WebSocket initiates snapshot and event replay.

Stop invokes `cancelTurn()` through the assistant-ui runtime's stop handler.
It sends `{ "cancel": true }` on the existing socket and keeps consuming final
output until the backend reports `busy=false`. AI SDK recovery streams do not
receive an abort signal, so cancellation does not depend on `chat.stop()`.
Closing a stream for a user-message boundary or disconnect never cancels a turn.

## Connection lifecycle

The backend permits one WebSocket per session node. `acquireTransport(url)` and
`releaseTransport(url)` maintain one ref-counted transport for each node URL so
chat and model selection commands reuse the same connection. Opening a separate
one-shot command socket would replace and close the chat socket.

The chat loader owns the socket lifecycle. A real Chat unmount closes its
socket so a new Chat gets a fresh snapshot and replay, even when a model
subscriber still references the transport. StrictMode's initial effect probe
runs before the loader hands off the snapshot. Each snapshot is applied once;
resubscribing must not replace live messages with cached history.

The global stream preference is persisted as `auto`, `full`, or `concise`.
`auto` resolves once at application startup: viewports below 768px use
`concise`, and wider viewports use `full`. Resizing does not change the resolved
mode. A preference change reconnects the visible session node immediately;
other mounted session and subagent sockets are released, then reconnect with
the new mode only when selected.

The transport buffers an ordered sequence of assistant segments and started
user messages. A user echo or `busy=false` seals the preceding segment when
its frame arrives, even without a reader. A sealed segment remains available
until consumed. The panel drains the sequence serially after applying the
snapshot: it waits for each SDK reader to finish before inserting the next
user message or starting another reader. A second reader cannot take over
an open segment mid-part.

User input remains enabled while a retained turn is busy. The composer sends a
reply without optimistically appending it or creating another response stream.
The matching typed `cmd-client-input` lifecycle event clears pending UI on
receipt, even if a recovery snapshot supersedes the queued user echo. Normal
messages are acknowledged only when they start, not when the server queues
them. On turn end, connection loss, a fresh snapshot, or after 60 seconds
without a matching acknowledgement, the panel shows “Delivery not confirmed”
and keeps the local input available to copy or dismiss. This is not a rejection:
a late acknowledgement can still clear the notice on the same socket. Replay
lacks the original client ID, so Darox cannot infer delivery from it and does
not resend automatically. The backend's started message payload remains the single source of truth for
inserting a user message into the visible timeline: it closes the preceding AI
SDK assistant segment and starts another on the same WebSocket, while
`cmd-turn-state busy=false` closes the final segment.

This deliberately separates the retained-turn stream from AI SDK message
streams: one busy epoch may contain multiple short assistant segments separated
by echoed user inputs, but it uses one persistent WebSocket connection.

## Backend ordering contract

- Send `cmd-turn-state busy=true` before output for a retained turn.
- Treat a started message payload in `cmd-client-input` as an ordered barrier: preceding assistant chunks
  belong above that user message and later chunks belong below it.
- Send `cmd-turn-state busy=false` only after the final output chunk.
- Echo the connection-local `client_message_id` and trusted `input_id` for a
  newly accepted client input. Replayed inputs contain only `input_id`; user
  message metadata carries that same value as `user_input_id` so timeline
  boundaries retain stable identity across snapshots.
- `finish`, `stream-close`, and `step-done` are not needed by this frontend.

## Input kinds

User-role messages may carry an input kind in
`UIMessage.metadata.custom.input_kind`. Darox recognizes `user`, `shell`, and
`collaboration`; missing or unrecognized values use the ordinary user bubble.
Shell and Collaboration render as left-aligned, fully expanded
notification cards with plain text/newlines and copy only (no edit/resend).
Collaboration uses a subtle blue heading and divider. Both started input echoes
and snapshot history preserve this metadata without changing the message role.

The right-side input directory excludes recognized Shell/Collaboration notices.
History folding still counts every user-role boundary as before; directory
filtering does not change section boundaries or hide notices from the timeline.

## Limitations

- The backend must send started message payloads in timeline order: all chunks for the
  preceding assistant segment before it, and all chunks affected by that input
  after it.
- `cmd-turn-state busy=false` must be ordered after the final output chunk.
- An unexpected socket close errors the active stream and pending state load.
  The transport does not automatically retry; remounting or reloading opens a
  new socket, whose snapshot and cached events restore server state.
- Saved inactive nodes can be connected; submitting input starts their runtime
  lazily.

## Files

- `components/darox-ui/websocket-chat-transport.ts` — transport and shared cache.
- `components/darox-ui/stream-mode-store.ts` — persisted preference and startup-only auto detection.
- `components/darox-ui/agent-tab-panel.tsx` — history bootstrap, chat wiring, and lazy mode reconnection.
- `components/darox-ui/model-pill.tsx` — model state subscription and switching.
