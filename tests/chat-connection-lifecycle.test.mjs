import assert from "node:assert/strict";
import { MessageRepository } from "@assistant-ui/core/internal";
import { registerHooks } from "node:module";
import { test } from "node:test";
// The React barrel opens a MessagePort under Node; load only the converter.
import { convertExternalMessages } from "../node_modules/@assistant-ui/core/dist/react/runtimes/external-message-converter.js";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      return nextResolve(
        new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href,
        context,
      );
    }
    return nextResolve(specifier, context);
  },
});

const { createChatSnapshotTracker, getChatRuntimeError, startChatConnection } =
  await import("../components/darox-ui/chat-connection-lifecycle.ts");
const { acquireTransport, releaseTransport, WebSocketConnectionClosedError } =
  await import("../components/darox-ui/websocket-chat-transport.ts");

const chatWithoutError = { error: undefined, clearError: assert.fail };

function mockSnapshotTransport() {
  let snapshot;
  const stateListeners = new Set();
  const disconnectListeners = new Set();
  return {
    onState(listener) {
      stateListeners.add(listener);
      if (snapshot) listener(snapshot);
      return () => stateListeners.delete(listener);
    },
    onDisconnect(listener) {
      disconnectListeners.add(listener);
      return () => disconnectListeners.delete(listener);
    },
    receive(state) {
      snapshot = state;
      for (const listener of stateListeners) listener(state);
    },
    disconnect() {
      snapshot = undefined;
      for (const listener of disconnectListeners) listener();
    },
  };
}

test("effect replay preserves live messages after normalized initial history", () => {
  const transport = mockSnapshotTransport();
  const initialState = { history: [{ id: "duplicate" }, { id: "duplicate" }] };
  transport.receive(initialState);
  const subscribe = createChatSnapshotTracker(initialState, chatWithoutError);
  let prepared = 0;
  let ready = false;
  // AgentChat can start with a different history array after repairing IDs.
  let messages = [initialState.history[0], { id: "duplicate:1" }];
  const callbacks = {
    prepare: () => prepared++,
    currentDrain: () => null,
    replaceHistory: (state) => {
      messages = state.history;
    },
    setReady: (value) => {
      ready = value;
    },
  };
  const cleanup = subscribe(transport, callbacks);
  const liveMessages = [...messages, { id: "live" }];
  messages = liveMessages;
  assert.equal(ready, true);
  assert.equal(prepared, 1);

  cleanup();
  assert.equal(ready, false);
  const unsubscribe = subscribe(transport, callbacks);
  transport.receive(initialState);
  assert.equal(ready, true);
  assert.equal(prepared, 1);
  assert.equal(messages, liveMessages);
  unsubscribe();
});

test("recovery waits for the old drain and only applies the latest snapshot", async () => {
  const transport = mockSnapshotTransport();
  const subscribe = createChatSnapshotTracker(null, chatWithoutError);
  let finish;
  const oldDrain = new Promise((resolve) => {
    finish = resolve;
  });
  const applied = [];
  let ready = false;
  const cleanup = subscribe(transport, {
    prepare() {},
    currentDrain: () => oldDrain,
    replaceHistory: (state) => applied.push(state),
    setReady: (value) => {
      ready = value;
    },
  });
  transport.receive({ history: [{ id: "disconnected" }] });
  transport.disconnect();
  transport.receive({ history: [{ id: "superseded" }] });
  const latest = { history: [{ id: "latest" }] };
  transport.receive(latest);
  assert.deepEqual(applied, []);
  assert.equal(ready, false);

  finish();
  await oldDrain;
  assert.deepEqual(applied, [latest]);
  assert.equal(ready, true);
  cleanup();
});

test("a disconnect before the first reply chunk does not leave an assistant branch", () => {
  const messages = [
    { id: "earlier-user", role: "user", content: "Earlier question" },
    { id: "earlier-assistant", role: "assistant", content: "Earlier answer" },
    { id: "user", role: "user", content: "Question" },
  ];
  const repository = new MessageRepository();
  const render = (timeline, error) => {
    const rendered = convertExternalMessages(
      timeline,
      (message) => message,
      false,
      {
        error: getChatRuntimeError(error)?.message,
      },
    );
    rendered.forEach((message, index) => {
      repository.addOrUpdateMessage(rendered[index - 1]?.id ?? null, message);
    });
    repository.resetHead(rendered.at(-1).id);
  };

  render(messages, new WebSocketConnectionClosedError());
  render([
    ...messages,
    { id: "assistant:user", role: "assistant", content: "Completed offline" },
  ]);
  assert.deepEqual(repository.getBranches("assistant:user"), [
    "assistant:user",
  ]);
  const modelError = new Error("Model failed");
  assert.equal(getChatRuntimeError(modelError), modelError);
});

test("an idle recovery clears only the old WebSocket error after the drain", async () => {
  const transport = mockSnapshotTransport();
  const initial = { history: [], busy: false };
  transport.receive(initial);
  let finishDrain;
  let drain = null;
  const chat = {
    error: undefined,
    clearError() {
      this.error = undefined;
    },
  };
  const subscribe = createChatSnapshotTracker(initial, chat);
  let ready = false;
  const cleanup = subscribe(transport, {
    prepare() {},
    currentDrain: () => drain,
    replaceHistory() {},
    setReady: (value) => {
      ready = value;
    },
  });

  drain = new Promise((resolve) => {
    finishDrain = resolve;
  });
  transport.disconnect();
  transport.receive({ history: [], busy: false });
  assert.equal(ready, false);

  chat.error = new WebSocketConnectionClosedError();
  finishDrain();
  await drain;
  assert.equal(ready, true);
  assert.equal(chat.error, undefined);

  drain = null;
  const unrelatedError = new Error("Model failed");
  chat.error = unrelatedError;
  transport.disconnect();
  transport.receive({ history: [], busy: false });
  assert.equal(chat.error, unrelatedError);
  cleanup();
});

test("StrictMode skips the probed socket, while a true Chat remount gets fresh replay", async (t) => {
  const sockets = [];
  class MockWebSocket {
    static OPEN = 1;
    static CLOSED = 3;
    readyState = 1;
    constructor() {
      sockets.push(this);
      const id = String(sockets.length);
      queueMicrotask(() => {
        this.onopen?.();
        this.onmessage?.({
          data: JSON.stringify({
            type: "state",
            history: [{ type: "message", message: { id } }],
          }),
        });
      });
    }
    close() {
      this.readyState = MockWebSocket.CLOSED;
      this.onclose?.({ code: 1000 });
    }
  }
  const originalWebSocket = globalThis.WebSocket;
  globalThis.WebSocket = MockWebSocket;
  t.after(() => {
    globalThis.WebSocket = originalWebSocket;
  });
  const url = "ws://chat-remount";
  // A ModelPill-like subscriber keeps the URL cache entry alive throughout.
  const cachedTransport = acquireTransport(url, "test-profile:0");
  t.after(() => releaseTransport(url, "test-profile:0"));
  const mount = () => {
    let dispose;
    const ready = new Promise((resolve, reject) => {
      const transport = acquireTransport(url, "test-profile:0");
      assert.equal(transport, cachedTransport);
      const stop = startChatConnection(transport, resolve, reject);
      dispose = () => {
        stop();
        releaseTransport(url, "test-profile:0");
      };
    });
    return { ready, dispose };
  };

  // A StrictMode probe is set up and cleaned up before the real setup.
  const probe = startChatConnection(
    acquireTransport(url, "test-profile:0"),
    assert.fail,
    assert.fail,
  );
  probe();
  releaseTransport(url, "test-profile:0");
  const first = mount();
  const firstState = await first.ready;
  assert.equal(firstState.history[0].id, "1");
  assert.equal(sockets.length, 1);
  first.dispose();
  assert.equal(sockets[0].readyState, MockWebSocket.CLOSED);

  const next = mount();
  t.after(next.dispose);
  const nextState = await next.ready;
  assert.equal(nextState.history[0].id, "2");
  assert.notEqual(nextState, firstState);
});

for (const handoff of [false, true]) {
  test(
    handoff
      ? "abandoning a queued Chat does not cancel a live handoff"
      : "abandoning a queued Chat does not open a socket after the prior close",
    async (t) => {
      const sockets = [];
      class MockWebSocket {
        static OPEN = 1;
        static CLOSING = 2;
        static CLOSED = 3;
        readyState = MockWebSocket.OPEN;
        constructor() {
          sockets.push(this);
          queueMicrotask(() => {
            this.onopen?.();
            this.onmessage?.({
              data: JSON.stringify({ type: "state", history: [] }),
            });
          });
        }
        close() {
          this.readyState = MockWebSocket.CLOSING;
        }
        finishClose() {
          assert.equal(this.readyState, MockWebSocket.CLOSING);
          this.readyState = MockWebSocket.CLOSED;
          this.onclose?.({ code: 1000 });
        }
      }
      const originalWebSocket = globalThis.WebSocket;
      globalThis.WebSocket = MockWebSocket;
      t.after(() => {
        globalThis.WebSocket = originalWebSocket;
      });

      const url = `ws://chat-delayed-close-${handoff ? "handoff" : "abandoned"}`;
      const transport = acquireTransport(url, "test-profile:0");
      t.after(() => releaseTransport(url, "test-profile:0"));
      const mount = () => {
        let dispose;
        const ready = new Promise((resolve, reject) => {
          dispose = startChatConnection(transport, resolve, reject);
        });
        return { ready, dispose };
      };

      const first = mount();
      const firstState = await first.ready;
      first.dispose();
      assert.equal(sockets[0].readyState, MockWebSocket.CLOSING);

      const stopAbandoned = startChatConnection(
        transport,
        assert.fail,
        assert.fail,
      );
      // Let the mount enter waitForState before cleaning it up. For the
      // handoff case, both attempts must be waiting on the same close.
      const overlapping = handoff ? mount() : null;
      await Promise.resolve();
      assert.equal(sockets.length, 1);
      stopAbandoned();
      sockets[0].finishClose();
      if (!handoff) {
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(sockets.length, 1);
      }

      const live = overlapping ?? mount();
      t.after(live.dispose);
      assert.notEqual(await live.ready, firstState);
      assert.equal(sockets.length, 2);
    },
  );
}
