import assert from "node:assert/strict";
import { Chat } from "@ai-sdk/react";
import { registerHooks } from "node:module";
import { test } from "node:test";
import {
  getAcknowledgedInputClientId,
  getStartedUserEcho,
} from "../components/darox-ui/chat-input-ack.ts";
import { updatePendingUserMessages } from "../components/darox-ui/pending-user-messages.ts";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/"))
      return nextResolve(
        new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href,
        context,
      );
    return nextResolve(specifier, context);
  },
});

const {
  acquireTransport,
  releaseTransport,
  SESSION_UNLOADED_CLOSE_CODE,
  WebSocketChatTransport,
  WebSocketConnectionClosedError,
} = await import("../components/darox-ui/websocket-chat-transport.ts");

test("explicit stop cancels a recovered turn while preserving final output and connection", async (t) => {
  const sockets = [];
  class MockWebSocket {
    static OPEN = 1;
    static CLOSED = 3;
    readyState = 1;
    sent = [];
    constructor() {
      sockets.push(this);
      queueMicrotask(() => {
        this.onopen();
        this.receive({ type: "state", history: [], busy: true });
      });
    }
    send(data) {
      this.sent.push(JSON.parse(data));
    }
    receive(frame) {
      this.onmessage({ data: JSON.stringify(frame) });
    }
    close() {
      this.readyState = 3;
      this.onclose?.({ code: 1000 });
    }
  }
  const originalWebSocket = globalThis.WebSocket;
  globalThis.WebSocket = MockWebSocket;
  t.after(() => {
    globalThis.WebSocket = originalWebSocket;
  });
  const transport = new WebSocketChatTransport({ url: "ws://test" });
  t.after(() => transport.close());
  await transport.waitForState();
  sockets[0].receive({ type: "text-start", id: "answer" });
  const stream = await transport.reconnectToStream({ chatId: "test" });
  const reader = stream.getReader();
  const socket = sockets[0];
  transport.cancelTurn();
  assert.deepEqual(socket.sent, [{ cancel: true }]);

  const finalChunk = { type: "finish", finishReason: "stop" };
  socket.receive(finalChunk);
  socket.receive({ type: "cmd-turn-state", busy: false });
  assert.equal((await reader.read()).value.type, "text-start");
  assert.deepEqual(await reader.read(), { value: finalChunk, done: false });
  assert.equal((await reader.read()).done, true);
  assert.equal(transport.connected, true);

  transport.close();
  assert.deepEqual(socket.sent, [{ cancel: true }]);
  assert.throws(() => transport.cancelTurn(), /disconnected/);
  assert.equal(sockets.length, 1);
});

test("ensureOpen waits for pending socket closure before establishing a new connection", async (t) => {
  const sockets = [];
  let finishCloseSocket = null;
  class MockWebSocket {
    static OPEN = 1;
    static CLOSED = 3;
    readyState = 1;
    sent = [];
    constructor() {
      sockets.push(this);
      queueMicrotask(() => {
        this.onopen?.();
        this.onmessage?.({
          data: JSON.stringify({ type: "state", history: [], busy: false }),
        });
      });
    }
    send(data) {
      this.sent.push(JSON.parse(data));
    }
    close() {
      this.readyState = 3;
      finishCloseSocket = () => {
        this.onclose?.({ code: 1000 });
      };
    }
  }
  const originalWebSocket = globalThis.WebSocket;
  globalThis.WebSocket = MockWebSocket;
  t.after(() => {
    globalThis.WebSocket = originalWebSocket;
  });

  const transport = new WebSocketChatTransport({ url: "ws://test-closing" });
  t.after(() => transport.close());

  await transport.waitForState();
  assert.equal(sockets.length, 1);
  assert.equal(transport.connected, true);

  // Initiate close with deferred onclose callback
  transport.close();
  assert.equal(transport.connected, false);

  // Calling waitForState while close is in progress should not create a second socket immediately
  const statePromise = transport.waitForState();
  assert.equal(sockets.length, 1);

  // Complete previous socket closure
  assert.notEqual(finishCloseSocket, null);
  finishCloseSocket();

  const state = await statePromise;
  assert.equal(sockets.length, 2);
  assert.deepEqual(state.history, []);
  assert.equal(transport.connected, true);
});

test("unexpected disconnect rejects pending state with a recoverable error", async (t) => {
  const sockets = [];
  class MockWebSocket {
    static OPEN = 1;
    static CLOSED = 3;
    readyState = 0;
    constructor() {
      sockets.push(this);
    }
    open() {
      this.readyState = 1;
      this.onopen?.();
    }
    receive(frame) {
      this.onmessage?.({ data: JSON.stringify(frame) });
    }
    close() {
      this.readyState = 3;
      this.onclose?.({ code: 1006 });
    }
  }
  const originalWebSocket = globalThis.WebSocket;
  globalThis.WebSocket = MockWebSocket;
  t.after(() => {
    globalThis.WebSocket = originalWebSocket;
  });
  const transport = new WebSocketChatTransport({ url: "ws://test-recovery" });
  t.after(() => transport.close());

  const opening = transport.waitForState();
  sockets[0].close();
  await assert.rejects(opening, WebSocketConnectionClosedError);

  const waiting = transport.waitForState();
  sockets[1].open();
  await new Promise((resolve) => setImmediate(resolve));
  sockets[1].close();
  await assert.rejects(waiting, WebSocketConnectionClosedError);

  const recovered = transport.waitForState();
  sockets[2].open();
  sockets[2].receive({ type: "state", history: [], busy: false });
  assert.deepEqual((await recovered).history, []);
});

test("model selection survives resubscription without replaying chat history", async (t) => {
  const sockets = [];
  class MockWebSocket {
    static OPEN = 1;
    static CLOSED = 3;
    readyState = 1;
    sent = [];
    constructor() {
      sockets.push(this);
      queueMicrotask(() => {
        this.onopen?.();
        this.receive({
          type: "state",
          history: [],
          model: "default",
          busy: false,
        });
      });
    }
    send(data) {
      this.sent.push(JSON.parse(data));
    }
    receive(frame) {
      this.onmessage?.({ data: JSON.stringify(frame) });
    }
    close() {
      this.readyState = 3;
      this.onclose?.({ code: 1000 });
    }
  }
  const originalWebSocket = globalThis.WebSocket;
  globalThis.WebSocket = MockWebSocket;
  const transport = new WebSocketChatTransport({ url: "ws://model-session" });
  const other = new WebSocketChatTransport({ url: "ws://other-session" });
  t.after(() => {
    transport.close();
    other.close();
    globalThis.WebSocket = originalWebSocket;
  });
  await transport.waitForState();
  await other.waitForState();
  let stateNotifications = 0;
  transport.onState(() => stateNotifications++);
  const models = [];
  const unsubscribe = transport.onModel((model) => models.push(model));
  const complete = async (event, status) => {
    const pending = transport.sendCommand(event);
    await new Promise((resolve) => setImmediate(resolve));
    const socket = sockets[0];
    const { client_message_id } = socket.sent.at(-1);
    socket.receive({
      type: "cmd-client-input",
      client_message_id,
      input_id: client_message_id,
      payload: { type: "command", command: event },
    });
    socket.receive({
      type: "cmd-command-completed",
      input: { input_id: client_message_id },
      status,
    });
    return pending;
  };

  await complete({ type: "SetModelEvent", model_ref: "selected" }, "handled");
  assert.deepEqual(models, ["default", "selected"]);
  assert.equal(stateNotifications, 1);
  unsubscribe();
  const restored = [];
  const off = transport.onModel((model) => restored.push(model));
  assert.deepEqual(restored, ["selected"]);
  assert.equal((await transport.waitForState()).model, "selected");
  assert.equal((await other.waitForState()).model, "default");

  await complete({ type: "SetModelEvent", model_ref: "rejected" }, "error");
  await complete({ type: "OtherEvent", model_ref: "unrelated" }, "handled");
  assert.deepEqual(restored, ["selected"]);
  assert.equal((await transport.waitForState()).model, "selected");

  sockets[0].receive({
    type: "state",
    history: [],
    model: "server-model",
    busy: false,
  });
  assert.deepEqual(restored, ["selected", "server-model"]);
  assert.equal(stateNotifications, 2);
  off();
  sockets[0].receive({
    type: "state",
    history: [],
    model: "latest",
    busy: false,
  });
  assert.deepEqual(restored, ["selected", "server-model"]);
  let latest;
  transport.onModel((model) => {
    latest = model;
  });
  assert.equal(latest, "latest");
});

test("session URLs use full node paths through the Manager proxy", async (t) => {
  const { httpBaseToWsUrl } = await import(
    "../components/darox-ui/websocket-chat-transport.ts"
  );
  const { sessionApiUrl } = await import("../lib/session-url.ts");
  const { setBackendAuthToken } = await import("../lib/backend-auth.ts");
  const { sessionToAgentTab } = await import(
    "../components/darox-ui/agent-store.ts"
  );
  setBackendAuthToken("test token");
  t.after(() => setBackendAuthToken());
  const base = "https://manager.test/api/profiles/coder/proxy";
  for (const path of [
    ["root"],
    ["root", "child"],
    ["root", "child", "grandchild"],
  ]) {
    const tab = sessionToAgentTab({ id: path.at(-1), path, children: [] });
    const sessionPath = tab.path.join("/");
    const ws = new URL(httpBaseToWsUrl(base, sessionPath, "full"));
    assert.equal(ws.protocol, "wss:");
    assert.equal(
      ws.pathname,
      `/api/profiles/coder/proxy/api/sessions/${sessionPath}/ws`,
    );
    assert.equal(ws.searchParams.get("stream_mode"), "full");
    assert.equal(ws.searchParams.has("token"), false);
    assert.equal(ws.searchParams.has("ticket"), false);
    assert.equal(
      sessionApiUrl(base, sessionPath, "suggestions"),
      `${base}/api/sessions/${sessionPath}/suggestions`,
    );
  }
});

test("Bearer WS opens use a fresh path-bound ticket; concurrent waiters share one attempt", async (t) => {
  const requests = [];
  const sockets = [];
  const pathname = "/api/profiles/coder/proxy/api/sessions/root/child/ws";
  const url = `wss://manager.test${pathname}?stream_mode=full`;
  t.mock.method(globalThis, "fetch", async (input, options) => {
    requests.push({ input, options });
    return Response.json({ ticket: `ticket-${requests.length}` });
  });
  const original = globalThis.WebSocket;
  globalThis.WebSocket = class {
    static OPEN = 1;
    static CLOSED = 3;
    readyState = 1;
    constructor(url) {
      this.url = new URL(url);
      sockets.push(this);
      queueMicrotask(() => {
        this.onopen?.();
        this.onmessage?.({
          data: JSON.stringify({
            type: "state",
            history: [],
            model: null,
            busy: false,
          }),
        });
      });
    }
    close() {
      this.readyState = 3;
      this.onclose?.({ code: 1006 });
    }
  };
  t.after(() => {
    globalThis.WebSocket = original;
  });
  const transport = new WebSocketChatTransport({
    url,
    token: "deployment-key",
  });
  await Promise.all([transport.waitForState(), transport.waitForState()]);
  assert.equal(requests.length, 1);
  sockets[0].close();
  await transport.waitForState();
  assert.equal(requests.length, 2);
  for (const { input, options } of requests) {
    assert.equal(input.href, "https://manager.test/auth/ws-ticket");
    assert.equal(options.method, "POST");
    assert.equal(options.headers.Authorization, "Bearer deployment-key");
    assert.equal(options.credentials, "omit");
    assert.deepEqual(JSON.parse(options.body), { path: pathname });
  }
  assert.deepEqual(
    sockets.map(({ url }) => Object.fromEntries(url.searchParams)),
    [
      { stream_mode: "full", ticket: "ticket-1" },
      { stream_mode: "full", ticket: "ticket-2" },
    ],
  );
  transport.close();
});

const { createChatSnapshotTracker } = await import(
  "../components/darox-ui/chat-connection-lifecycle.ts"
);

async function openTimeline(t, { identity, snapshots = [] } = {}) {
  let socket;
  let connectionCount = 0;
  class MockSocket {
    static OPEN = 1;
    static CLOSED = 3;
    readyState = 1;
    sent = [];
    constructor() {
      socket = this;
      const snapshot = snapshots[connectionCount++] ?? {
        type: "state",
        history: [],
        busy: false,
      };
      queueMicrotask(() => {
        this.onopen();
        this.emit(snapshot);
      });
    }
    send(raw) {
      this.sent.push(JSON.parse(raw));
    }
    emit(frame) {
      this.onmessage({ data: JSON.stringify(frame) });
    }
    close() {
      this.readyState = 3;
      this.onclose?.({ code: 1000 });
    }
  }
  const original = globalThis.WebSocket;
  globalThis.WebSocket = MockSocket;
  const url = "ws://timeline";
  const transport = identity
    ? acquireTransport(url, identity)
    : new WebSocketChatTransport({ url });
  t.after(() => {
    transport.close();
    if (identity) releaseTransport(url, identity);
    globalThis.WebSocket = original;
  });
  await transport.waitForState();
  return {
    transport,
    get socket() {
      return socket;
    },
    chat: new Chat({ transport }),
  };
}

test("inputs, edits and commands do not reopen a disconnected chat socket", async (t) => {
  const { transport, socket, chat } = await openTimeline(t);
  transport.close();
  const reply = {
    id: "question",
    role: "user",
    parts: [{ type: "text", text: "question" }],
  };
  await assert.rejects(
    transport.sendUserInput(reply),
    WebSocketConnectionClosedError,
  );
  await assert.rejects(
    transport.sendCommand({ type: "SetModelEvent", model_ref: "test" }),
    WebSocketConnectionClosedError,
  );
  await chat.sendMessage({ text: "question" });
  assert.ok(chat.error instanceof WebSocketConnectionClosedError);
  assert.deepEqual(socket.sent, []);
  assert.equal(transport.connected, false);
});

function emitText(socket, id, text) {
  socket.emit({ type: "text-start", id });
  socket.emit({ type: "text-delta", id, delta: text });
  socket.emit({ type: "text-end", id });
}

function emitUser(socket, id) {
  const message = { id, role: "user", parts: [{ type: "text", text: id }] };
  socket.emit({
    type: "cmd-client-input",
    input_id: id,
    payload: { type: "message", status: "started", message },
  });
  return message;
}

test("assistant IDs match across live output, reconnect replay, and completed snapshots", async (t) => {
  const firstId = "assistant-segment-first";
  const secondId = "assistant-segment-second";
  const firstAnswer = "first answer";
  const secondAnswer = "second answer";
  const input = (id) => ({
    id,
    role: "user",
    parts: [{ type: "text", text: id }],
    metadata: { custom: { user_input_id: id } },
  });
  const emitInput = (socket, id, clientId) => {
    socket.emit({
      type: "cmd-client-input",
      input_id: id,
      client_message_id: clientId,
      payload: { type: "message", status: "started", message: input(id) },
    });
  };
  const assistant = (id, text) => ({
    id,
    role: "assistant",
    parts: [{ type: "text", text, state: "done" }],
  });
  const messages = [
    input("first input"),
    assistant(firstId, firstAnswer),
    input("second input"),
    assistant(secondId, secondAnswer),
  ];
  const completed = {
    type: "state",
    busy: false,
    history: messages.map((message) => ({ type: "message", message })),
  };
  const timeline = await openTimeline(t, {
    snapshots: [
      undefined,
      { type: "state", history: [], busy: true },
      completed,
    ],
  });
  const { chat, transport } = timeline;
  const subscribeToSnapshots = createChatSnapshotTracker(
    await transport.waitForState(),
    chat,
  );
  t.after(
    subscribeToSnapshots(transport, {
      prepare() {},
      currentDrain: () => null,
      replaceHistory: ({ history }) => {
        chat.messages = history;
      },
      setReady() {},
    }),
  );
  const readInput = () => {
    const message = getStartedUserEcho(transport.takeUserBoundary());
    assert.ok(message);
    chat.messages = [...chat.messages, message];
  };
  const emitAssistant = (socket, messageId, text) => {
    socket.emit({ type: "start", messageId });
    emitText(socket, "text-part", text);
  };
  const visible = (history) =>
    history.map(({ id, role, parts }) => [
      id,
      role,
      parts.map((part) => part.text),
    ]);

  const liveSocket = timeline.socket;
  liveSocket.emit({ type: "cmd-turn-state", busy: true });
  emitInput(liveSocket, "first input", "first client id");
  readInput();
  const live = chat.resumeStream();
  emitAssistant(liveSocket, firstId, firstAnswer);
  emitInput(liveSocket, "second input", "second client id");
  await live;
  assert.equal(chat.error, undefined);
  assert.deepEqual(visible(chat.messages), visible(messages.slice(0, 2)));

  // The checkpoint precedes the whole active turn. Replace history before
  // replaying the already seen segment and its following user boundary.
  liveSocket.close();
  const recovering = await transport.waitForState();
  assert.equal(recovering.busy, true);
  assert.deepEqual(chat.messages, []);
  const replaySocket = timeline.socket;
  assert.notEqual(replaySocket, liveSocket);
  emitInput(replaySocket, "first input");
  emitAssistant(replaySocket, firstId, firstAnswer);
  emitInput(replaySocket, "second input");
  emitAssistant(replaySocket, secondId, secondAnswer);
  replaySocket.emit({ type: "cmd-turn-state", busy: false });
  readInput();
  await chat.resumeStream();
  readInput();
  await chat.resumeStream();
  assert.equal(chat.error, undefined);
  assert.deepEqual(visible(chat.messages), visible(messages));
  assert.equal(transport.hasTimelineEntries, false);

  replaySocket.close();
  const snapshot = await transport.waitForState();
  assert.equal(snapshot.busy, false);
  assert.deepEqual(visible(snapshot.history), visible(chat.messages));
  assert.deepEqual(visible(chat.messages), visible(messages));
  assert.equal(await transport.reconnectToStream({ chatId: chat.id }), null);
});

test("a submitted input starts waiting before the first output chunk", async (t) => {
  const { transport, socket, chat } = await openTimeline(t);
  const reply = {
    id: "question",
    role: "user",
    parts: [{ type: "text", text: "question" }],
  };
  await transport.sendUserInput(reply);
  assert.deepEqual(socket.sent, [{ reply }]);

  socket.emit({ type: "cmd-turn-state", busy: true });
  const input = emitUser(socket, "question");
  assert.deepEqual(transport.takeUserBoundary().payload.message, input);
  chat.messages = [input];
  const reading = chat.resumeStream();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(chat.status, "submitted");
  assert.deepEqual(chat.messages, [input]);

  emitText(socket, "answer", "reply");
  socket.emit({ type: "cmd-turn-state", busy: false });
  await reading;
  assert.equal(chat.status, "ready");
  assert.deepEqual(
    chat.messages.map((message) => message.parts[0].text),
    ["question", "reply"],
  );
});

test("a user boundary closes a claimed waiting stream before the next segment", async (t) => {
  const { transport, socket, chat } = await openTimeline(t);
  socket.emit({ type: "cmd-turn-state", busy: true });
  const waiting = chat.resumeStream();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(chat.status, "submitted");

  const input = emitUser(socket, "question");
  await waiting;
  assert.deepEqual(chat.messages, []);
  assert.deepEqual(transport.takeUserBoundary().payload.message, input);
  chat.messages = [input];
  const reading = chat.resumeStream();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(chat.status, "submitted");
  emitText(socket, "answer", "reply");
  socket.emit({ type: "cmd-turn-state", busy: false });
  await reading;
  assert.deepEqual(
    chat.messages.map((message) => message.parts[0].text),
    ["question", "reply"],
  );
});

test("a busy snapshot starts waiting and an empty turn returns to ready", async (t) => {
  const { transport, socket, chat } = await openTimeline(t);
  socket.emit({ type: "state", history: [], busy: true });
  const reading = chat.resumeStream();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(chat.status, "submitted");
  socket.emit({ type: "cmd-turn-state", busy: false });
  await reading;
  assert.equal(chat.status, "ready");
  assert.deepEqual(chat.messages, []);
  assert.equal(transport.hasTimelineEntries, false);
});

test("a second resume never takes half a text part from its reader", async (t) => {
  const { transport, socket, chat } = await openTimeline(t);
  socket.emit({ type: "cmd-turn-state", busy: true });
  socket.emit({ type: "text-start", id: "a" });
  socket.emit({ type: "text-delta", id: "a", delta: "first " });
  const reading = chat.resumeStream();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(
    await transport.reconnectToStream({ chatId: "duplicate" }),
    null,
  );
  socket.emit({ type: "text-delta", id: "a", delta: "second" });
  socket.emit({ type: "text-end", id: "a" });
  socket.emit({ type: "cmd-turn-state", busy: false });
  await reading;
  assert.equal(chat.error, undefined);
  assert.equal(chat.messages[0].parts[0].text, "first second");
});

test("completed output and user boundaries survive delayed readers in wire order", async (t) => {
  const { transport, socket, chat } = await openTimeline(t);
  socket.emit({ type: "cmd-turn-state", busy: true });
  const first = emitUser(socket, "first input");
  emitText(socket, "a", "first answer");
  const second = emitUser(socket, "second input");
  emitText(socket, "b", "second answer");
  socket.emit({ type: "cmd-turn-state", busy: false });
  assert.equal((await transport.waitForState()).busy, false);

  assert.equal(await transport.reconnectToStream({ chatId: "early" }), null);
  assert.deepEqual(transport.takeUserBoundary().payload.message, first);
  chat.messages = [first];
  await chat.resumeStream();
  assert.deepEqual(transport.takeUserBoundary().payload.message, second);
  chat.messages = [...chat.messages, second];
  await chat.resumeStream();
  assert.equal(chat.error, undefined);
  assert.deepEqual(
    chat.messages.map((message) => message.parts[0].text),
    ["first input", "first answer", "second input", "second answer"],
  );
  assert.equal(transport.hasTimelineEntries, false);
});

test("an active reader flushes before a later input and buffered reply are replayed", async (t) => {
  const { transport, socket, chat } = await openTimeline(t);
  socket.emit({ type: "cmd-turn-state", busy: true });
  const first = emitUser(socket, "first input");
  assert.deepEqual(transport.takeUserBoundary().payload.message, first);
  chat.messages = [first];
  const reading = chat.resumeStream();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(chat.status, "submitted");

  // Deliver the remainder in one burst, without letting the first reader settle.
  emitText(socket, "a", "first answer");
  const second = emitUser(socket, "second input");
  emitText(socket, "b", "second answer");
  socket.emit({ type: "cmd-turn-state", busy: false });
  await reading;
  assert.deepEqual(
    chat.messages.map((message) => message.parts[0].text),
    ["first input", "first answer"],
  );
  assert.equal(await transport.reconnectToStream({ chatId: "early" }), null);
  assert.deepEqual(transport.takeUserBoundary().payload.message, second);
  chat.messages = [...chat.messages, second];
  await chat.resumeStream();
  assert.equal(chat.error, undefined);
  assert.deepEqual(
    chat.messages.map((message) => message.parts[0].text),
    ["first input", "first answer", "second input", "second answer"],
  );
  assert.equal(transport.hasTimelineEntries, false);
});

test("the identity-scoped chat transport acknowledges its submitted input before snapshot recovery", async (t) => {
  const { transport, socket, chat } = await openTimeline(t, {
    identity: "test-profile:1",
  });
  const message = {
    id: "server-input",
    role: "user",
    parts: [{ type: "text", text: "question" }],
  };
  const reply = {
    ...message,
    id: "local-input",
    metadata: {
      custom: { chatInputEventResult: { client_message_id: "local-input" } },
    },
  };
  let pendingIds = [reply.id, "another-input"];
  t.after(
    transport.onCommand((cmd) => {
      const acknowledgedId = getAcknowledgedInputClientId(cmd);
      pendingIds = pendingIds.filter((id) => id !== acknowledgedId);
    }),
  );

  socket.emit({ type: "cmd-turn-state", busy: true });
  const reading = chat.resumeStream();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(chat.status, "submitted");
  await transport.sendUserInput(reply);
  assert.deepEqual(socket.sent, [{ reply }]);
  const { client_message_id } =
    socket.sent[0].reply.metadata.custom.chatInputEventResult;
  const started = {
    type: "cmd-client-input",
    input_id: "server-input",
    payload: { type: "message", status: "started", message },
  };
  socket.emit(started); // A replay has no local client id.
  assert.deepEqual(pendingIds, ["local-input", "another-input"]);
  socket.emit({ ...started, client_message_id });
  assert.deepEqual(pendingIds, ["another-input"]);
  assert.deepEqual(chat.messages, []);

  // The new snapshot supersedes the queued echo before the old reader settles.
  socket.emit({
    type: "state",
    history: [{ type: "message", message }],
    busy: false,
  });
  await reading;
  assert.equal(transport.takeUserBoundary(), undefined);
  assert.deepEqual((await transport.waitForState()).history, [message]);
  assert.deepEqual(pendingIds, ["another-input"]);
});

test("a reconnect does not confirm or resend an input whose live acknowledgement was lost", async (t) => {
  const connection = await openTimeline(t);
  const { transport, socket } = connection;
  const clientMessageId = "local-input";
  const reply = {
    id: clientMessageId,
    role: "user",
    parts: [{ type: "text", text: "queued question" }],
    metadata: {
      custom: { chatInputEventResult: { client_message_id: clientMessageId } },
    },
  };
  let pending = updatePendingUserMessages([], {
    type: "submit",
    item: { clientMessageId, message: reply, confirmationDeadline: 60_000 },
  });
  t.after(
    transport.onDisconnect(() => {
      pending = updatePendingUserMessages(pending, { type: "unconfirm" });
    }),
  );
  t.after(
    transport.onCommand((command) => {
      const acknowledgedId = getAcknowledgedInputClientId(command);
      if (acknowledgedId !== undefined) {
        pending = updatePendingUserMessages(pending, {
          type: "remove",
          clientMessageId: acknowledgedId,
        });
      }
    }),
  );

  socket.emit({ type: "cmd-turn-state", busy: true });
  await transport.sendUserInput(reply);
  assert.deepEqual(socket.sent, [{ reply }]);
  socket.close();
  assert.equal(pending[0].confirmationDeadline, null);

  await transport.waitForState();
  assert.notEqual(connection.socket, socket);
  connection.socket.emit({
    type: "cmd-client-input",
    input_id: "server-id",
    payload: {
      type: "message",
      status: "started",
      message: { id: "server-id", role: "user", parts: reply.parts },
    },
  });
  assert.equal(pending[0].message, reply);
  assert.equal(pending[0].confirmationDeadline, null);
  assert.deepEqual(connection.socket.sent, []);
});

test("an SDK edit or reload keeps reading after its own user echo", async (t) => {
  const { transport, socket, chat } = await openTimeline(t);
  const reading = chat.sendMessage({ text: "edited question" });
  await new Promise((resolve) => setImmediate(resolve));
  const reply = socket.sent[0].reply;
  socket.emit({ type: "cmd-turn-state", busy: true });
  socket.emit({
    type: "cmd-client-input",
    input_id: "accepted-edit",
    client_message_id:
      reply.metadata.custom.chatInputEventResult.client_message_id,
    payload: { type: "message", status: "started", message: reply },
  });
  emitText(socket, "a", "edited answer");
  socket.emit({ type: "cmd-turn-state", busy: false });
  await reading;
  assert.equal(chat.error, undefined);
  assert.deepEqual(
    chat.messages.map((message) => message.parts[0].text),
    ["edited question", "edited answer"],
  );
  assert.equal(transport.hasTimelineEntries, false);
});

test("a late cancellation cannot detach a newer segment's reader", async (t) => {
  const { transport, socket } = await openTimeline(t);
  socket.emit({ type: "cmd-turn-state", busy: true });
  emitText(socket, "old", "old");
  const old = await transport.reconnectToStream({ chatId: "worker" });
  socket.emit({ type: "cmd-turn-state", busy: false });
  socket.emit({ type: "cmd-turn-state", busy: true });
  socket.emit({ type: "text-start", id: "new" });
  const next = await transport.reconnectToStream({ chatId: "worker" });
  await old.cancel();
  socket.emit({ type: "text-delta", id: "new", delta: "new" });
  socket.emit({ type: "text-end", id: "new" });
  socket.emit({ type: "cmd-turn-state", busy: false });
  const chunks = [];
  for await (const chunk of next) chunks.push(chunk);
  assert.deepEqual(
    chunks.map((chunk) => chunk.type),
    ["text-start", "text-delta", "text-end"],
  );
  assert.equal(chunks[1].delta, "new");
  assert.equal(transport.connected, true);
});

test("sessions without a runtime remain connectable and writable, including new task agents", async () => {
  const { sessionToAgentTab } = await import(
    "../components/darox-ui/agent-store.ts"
  );
  const session = (id, path, active, children = []) => ({
    id,
    path,
    agent_name: id,
    active,
    workspace: "/workspace",
    children,
  });
  const tree = sessionToAgentTab(
    session("root", ["root"], true, [
      session("worker", ["root", "worker"], false, [
        session("nested", ["root", "worker", "nested"], false),
      ]),
    ]),
  );
  assert.equal(tree.status, "active");
  assert.equal(tree.subagents[0].status, "idle");
  assert.equal(tree.subagents[0].subagents[0].status, "idle");
  assert.equal(
    sessionToAgentTab(session("root", ["root"], false)).status,
    "idle",
  );
});

test("snapshot and started input echoes preserve input kind and unrelated metadata", async (t) => {
  let socket;
  class MockWebSocket {
    static OPEN = 1;
    readyState = 1;
    constructor() {
      socket = this;
      queueMicrotask(() => this.onopen());
    }
    receive(frame) {
      this.onmessage({ data: JSON.stringify(frame) });
    }
    close() {
      this.readyState = 3;
      this.onclose?.({ code: 1000 });
    }
  }
  const original = globalThis.WebSocket;
  globalThis.WebSocket = MockWebSocket;
  t.after(() => {
    globalThis.WebSocket = original;
  });
  const transport = new WebSocketChatTransport({ url: "ws://test" });
  t.after(() => transport.close());
  const commands = [];
  transport.onCommand((command) => commands.push(command));
  const waiting = transport.waitForState();
  await new Promise((resolve) => setImmediate(resolve));
  const messages = ["shell", "collaboration"].map((inputKind) => ({
    id: inputKind,
    role: "user",
    parts: [{ type: "text", text: "line one\nline two" }],
    metadata: {
      custom: {
        input_kind: inputKind,
        user_input_id: inputKind,
        extra: "keep",
      },
    },
  }));
  let snapshot;
  transport.onState((state) => {
    snapshot = state;
  });
  socket.receive({
    type: "state",
    history: messages.map((message) => ({ type: "message", message })),
    busy: false,
  });
  await waiting;
  assert.deepEqual(snapshot.history, messages);
  for (const message of messages) {
    socket.receive({
      type: "cmd-client-input",
      input_id: message.id,
      payload: { type: "message", status: "started", message },
    });
  }
  assert.deepEqual(
    commands.map((command) => command.payload.message),
    messages,
  );
});

test("an unload close is terminal for that transport, including during initial connection", async (t) => {
  const sockets = [];
  class MockWebSocket {
    static OPEN = 1;
    static CLOSED = 3;
    readyState = 0;
    constructor() {
      sockets.push(this);
      queueMicrotask(() => {
        if (sockets.length === 1) {
          this.readyState = 3;
          this.onclose({ code: SESSION_UNLOADED_CLOSE_CODE });
        } else {
          this.readyState = 1;
          this.onopen();
          this.onmessage({
            data: JSON.stringify({ type: "state", history: [], busy: false }),
          });
        }
      });
    }
    close() {
      this.readyState = 3;
      this.onclose?.({ code: 1000 });
    }
  }
  const originalWebSocket = globalThis.WebSocket;
  globalThis.WebSocket = MockWebSocket;
  t.after(() => {
    globalThis.WebSocket = originalWebSocket;
  });
  const url = "ws://test-unloaded";
  const unloaded = acquireTransport(url, "test-profile:0");
  const disconnects = [];
  unloaded.onDisconnect((code) => disconnects.push(code));
  await assert.rejects(unloaded.waitForState(), WebSocketConnectionClosedError);
  assert.deepEqual(disconnects, [SESSION_UNLOADED_CLOSE_CODE]);
  assert.equal(unloaded.unloaded, true);
  unloaded.close();
  await assert.rejects(unloaded.waitForState(), WebSocketConnectionClosedError);
  assert.equal(sockets.length, 1);
  releaseTransport(url, "test-profile:0");

  const reopened = acquireTransport(url, "test-profile:0");
  t.after(() => {
    reopened.close();
    releaseTransport(url, "test-profile:0");
  });
  assert.notEqual(reopened, unloaded);
  assert.deepEqual((await reopened.waitForState()).history, []);
  assert.equal(sockets.length, 2);
});

test("live mid-reply compaction and commands embed inline in chronological order", async (t) => {
  const { transport, socket, chat } = await openTimeline(t);
  const commands = [];
  t.after(transport.onCommand((cmd) => commands.push(cmd)));

  socket.emit({ type: "cmd-turn-state", busy: true });
  const input = emitUser(socket, "question");
  assert.deepEqual(transport.takeUserBoundary().payload.message, input);
  chat.messages = [input];

  const reading = chat.resumeStream();
  await new Promise((resolve) => setImmediate(resolve));

  socket.emit({ type: "start", messageId: "assistant:question" });
  emitText(socket, "t1", "before");
  socket.emit({
    type: "compaction",
    event_id: "comp-1",
    trigger: "token_threshold",
    llm_context_id: "ctx-2",
    timestamp: "2026-09-07T12:30:00+00:00",
  });
  socket.emit({
    type: "cmd-client-input",
    input_id: "cmd-1",
    client_message_id: "local-cmd-1",
    payload: { type: "command", status: "accepted", command: "/info" },
  });
  socket.emit({
    type: "cmd-command-completed",
    input: { input_id: "cmd-1", payload: { command: "/info" } },
    status: "handled",
    output: "details",
  });
  emitText(socket, "t2", "after");
  socket.emit({ type: "cmd-turn-state", busy: false });
  await reading;

  assert.equal(chat.error, undefined);
  assert.equal(chat.messages.length, 2);
  const reply = chat.messages[1];
  assert.deepEqual(
    reply.parts.map((part) => part.type),
    ["text", "data-compaction", "data-command", "text"],
  );
  assert.equal(reply.parts[0].text, "before");
  assert.equal(reply.parts[1].id, "comp-1");
  assert.equal(reply.parts[2].id, "cmd-1");
  assert.equal(reply.parts[2].data.status, "handled");
  assert.equal(reply.parts[2].data.output, "details");
  assert.equal(reply.parts[2].data.clientMessageId, "local-cmd-1");
  assert.equal(reply.parts[3].text, "after");

  const acceptedCmd = commands.find(
    (cmd) => cmd.type === "cmd-client-input" && cmd.input_id === "cmd-1",
  );
  assert.equal(acceptedCmd?.inline, true);
  assert.equal(acceptedCmd?.client_message_id, "local-cmd-1");
  const completedCmd = commands.find(
    (cmd) => cmd.type === "cmd-command-completed",
  );
  assert.equal(completedCmd?.inline, true);
  const compactionCmd = commands.find((cmd) => cmd.type === "compaction");
  assert.equal(compactionCmd?.inline, true);
});

test("command accepted before assistant output stays top-level even if completed mid-reply", async (t) => {
  const { transport, socket, chat } = await openTimeline(t);
  const commands = [];
  t.after(transport.onCommand((cmd) => commands.push(cmd)));

  socket.emit({ type: "cmd-turn-state", busy: true });
  const input = emitUser(socket, "question");
  assert.deepEqual(transport.takeUserBoundary().payload.message, input);
  chat.messages = [input];
  const reading = chat.resumeStream();
  await new Promise((resolve) => setImmediate(resolve));

  // Accepted while waiting before any assistant output has arrived.
  socket.emit({
    type: "cmd-client-input",
    input_id: "cmd-pre",
    payload: { type: "command", status: "accepted", command: "/info" },
  });
  emitText(socket, "t1", "reply");
  socket.emit({
    type: "cmd-command-completed",
    input: { input_id: "cmd-pre", payload: { command: "/info" } },
    status: "handled",
    output: "ok",
  });
  socket.emit({ type: "cmd-turn-state", busy: false });
  await reading;

  assert.deepEqual(
    chat.messages[1].parts.map((part) => part.type),
    ["text"],
  );
  const accepted = commands.find(
    (cmd) => cmd.type === "cmd-client-input" && cmd.input_id === "cmd-pre",
  );
  const completed = commands.find(
    (cmd) => cmd.type === "cmd-command-completed",
  );
  assert.equal(accepted?.inline, undefined);
  assert.equal(completed?.inline, undefined);
  assert.equal(completed?.inlineUpdate, undefined);
});

test("inline command completing after turn finishes emits inlineUpdate and unclaimed sealed segments update in place", async (t) => {
  const { transport, socket, chat } = await openTimeline(t);
  const commands = [];
  t.after(transport.onCommand((cmd) => commands.push(cmd)));

  // Case 1: claimed segment seals before command completes -> inlineUpdate
  socket.emit({ type: "cmd-turn-state", busy: true });
  const input1 = emitUser(socket, "q1");
  assert.deepEqual(transport.takeUserBoundary().payload.message, input1);
  chat.messages = [input1];
  const reading1 = chat.resumeStream();
  await new Promise((resolve) => setImmediate(resolve));

  emitText(socket, "t1", "ans1");
  socket.emit({
    type: "cmd-client-input",
    input_id: "cmd-slow",
    payload: { type: "command", status: "accepted", command: "/slow" },
  });
  socket.emit({ type: "cmd-turn-state", busy: false });
  await reading1;

  assert.equal(chat.messages[1].parts[1].type, "data-command");
  assert.equal(chat.messages[1].parts[1].data.status, "accepted");

  socket.emit({
    type: "cmd-command-completed",
    input: { input_id: "cmd-slow", payload: { command: "/slow" } },
    status: "handled",
    output: "late",
  });
  const lateUpdate = commands.find(
    (cmd) =>
      cmd.type === "cmd-command-completed" &&
      cmd.input?.input_id === "cmd-slow",
  );
  assert.equal(lateUpdate?.inlineUpdate, true);

  // Case 2: unclaimed sealed segment updates its buffered data-command chunk in place
  socket.emit({ type: "cmd-turn-state", busy: true });
  const input2 = emitUser(socket, "q2");
  emitText(socket, "t2", "ans2");
  socket.emit({
    type: "cmd-client-input",
    input_id: "cmd-buffered",
    payload: { type: "command", status: "accepted", command: "/buf" },
  });
  socket.emit({ type: "cmd-turn-state", busy: false });
  socket.emit({
    type: "cmd-command-completed",
    input: { input_id: "cmd-buffered", payload: { command: "/buf" } },
    status: "handled",
    output: "buffered-done",
  });

  assert.deepEqual(transport.takeUserBoundary().payload.message, input2);
  chat.messages = [...chat.messages, input2];
  await chat.resumeStream();
  const reply2 = chat.messages.at(-1);
  assert.equal(reply2.parts[1].type, "data-command");
  assert.equal(reply2.parts[1].data.status, "handled");
  assert.equal(reply2.parts[1].data.output, "buffered-done");
});

test("mid-turn busy reconnect preserves inline order across folded snapshot and live continuation", async (t) => {
  const initialSnapshot = {
    type: "state",
    busy: true,
    history: [
      {
        type: "message",
        message: {
          id: "u1",
          role: "user",
          parts: [{ type: "text", text: "go", state: "done" }],
        },
      },
      {
        type: "message",
        message: {
          id: "assistant:u1",
          role: "assistant",
          parts: [{ type: "text", text: "part 1", state: "done" }],
        },
      },
      {
        type: "compaction",
        event_id: "comp-1",
        trigger: "token_threshold",
        llm_context_id: "ctx-2",
        timestamp: "2026-09-07T12:30:00+00:00",
      },
    ],
  };
  const { transport, socket, chat } = await openTimeline(t, {
    snapshots: [initialSnapshot],
  });
  const state = await transport.waitForState();
  chat.messages = state.history;
  assert.equal(state.compactionMarkers.length, 0);

  const reading = chat.resumeStream();
  await new Promise((resolve) => setImmediate(resolve));

  socket.emit({
    type: "cmd-client-input",
    input_id: "cmd-after-reconnect",
    payload: { type: "command", status: "accepted", command: "/info" },
  });
  socket.emit({
    type: "cmd-command-completed",
    input: { input_id: "cmd-after-reconnect", payload: { command: "/info" } },
    status: "handled",
    output: "ok",
  });
  emitText(socket, "t2", "part 2");
  socket.emit({ type: "cmd-turn-state", busy: false });
  await reading;

  assert.equal(chat.messages.length, 2);
  assert.deepEqual(
    chat.messages[1].parts.map((part) => part.type),
    ["text", "data-compaction", "data-command", "text"],
  );
  assert.equal(chat.messages[1].parts[0].text, "part 1");
  assert.equal(chat.messages[1].parts[3].text, "part 2");
});
