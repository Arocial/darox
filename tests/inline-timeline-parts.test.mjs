import assert from "node:assert/strict";
import { test } from "node:test";
import {
  foldStateTimeline,
  updateInlineCommandInMessages,
} from "../components/darox-ui/inline-timeline-parts.ts";

const user = (id, text) => ({
  type: "message",
  message: {
    id,
    role: "user",
    parts: [{ type: "text", text, state: "done" }],
  },
});

const assistant = (id, text, metadata) => ({
  type: "message",
  message: {
    id,
    role: "assistant",
    parts: [{ type: "text", text, state: "done" }],
    ...(metadata ? { metadata } : {}),
  },
});

const command = (inputId, cmd, status = "handled", output = "ok") => ({
  type: "command",
  input_id: inputId,
  command: cmd,
  status,
  output,
});

const compaction = (eventId) => ({
  type: "compaction",
  event_id: eventId,
  trigger: "token_threshold",
  llm_context_id: "ctx-2",
  timestamp: "2026-09-07T12:30:00+00:00",
});

test("mid-reply commands and compactions fold into their containing assistant message in order", () => {
  const timeline = [
    user("u1", "question"),
    assistant("assistant:u1", "step 1", { custom: { kept: true } }),
    compaction("comp-1"),
    command("cmd-1", "/info", "handled", "details"),
    assistant("assistant:u1:1", "step 2"),
    command("cmd-2", "/model", "handled", "switched"),
    assistant("assistant:u1:2", "final"),
  ];

  const folded = foldStateTimeline(timeline);

  assert.equal(folded.history.length, 2);
  assert.deepEqual(folded.commandInputs, []);
  assert.deepEqual(folded.compactionMarkers, []);
  const reply = folded.history[1];
  assert.equal(reply.id, "assistant:u1");
  assert.deepEqual(reply.metadata, { custom: { kept: true } });
  assert.deepEqual(
    reply.parts.map((part) => part.type),
    ["text", "data-compaction", "data-command", "text", "data-command", "text"],
  );
  assert.equal(reply.parts[0].text, "step 1");
  assert.equal(reply.parts[1].id, "comp-1");
  assert.equal(reply.parts[2].id, "cmd-1");
  assert.equal(reply.parts[2].data.output, "details");
  assert.equal(reply.parts[3].text, "step 2");
  assert.equal(reply.parts[4].id, "cmd-2");
  assert.equal(reply.parts[5].text, "final");
});

test("boundary markers before assistant output, between turns, and trailing while idle stay top-level", () => {
  const timeline = [
    command("cmd-0", "/help"),
    user("u1", "first"),
    command("cmd-before-reply", "/info"),
    assistant("assistant:u1", "answer 1"),
    compaction("comp-between"),
    command("cmd-between", "/status"),
    user("u2", "second"),
    assistant("assistant:u2", "answer 2"),
    compaction("comp-trailing"),
    command("cmd-trailing", "/done"),
  ];

  const folded = foldStateTimeline(timeline, { busy: false });

  assert.deepEqual(
    folded.history.map((message) => message.id),
    ["u1", "assistant:u1", "u2", "assistant:u2"],
  );
  assert.deepEqual(
    folded.commandInputs.map((item) => [item.inputId, item.beforeMessageIndex]),
    [
      ["cmd-0", 0],
      ["cmd-before-reply", 1],
      ["cmd-between", 2],
      ["cmd-trailing", 4],
    ],
  );
  assert.deepEqual(
    folded.compactionMarkers.map((item) => [
      item.event_id,
      item.beforeMessageIndex,
    ]),
    [
      ["comp-between", 2],
      ["comp-trailing", 4],
    ],
  );
});

test("busy snapshots fold trailing markers only when they follow an assistant message", () => {
  const afterAssistant = foldStateTimeline(
    [user("u1", "q"), assistant("assistant:u1", "working"), compaction("c1")],
    { busy: true },
  );
  assert.equal(afterAssistant.compactionMarkers.length, 0);
  assert.deepEqual(
    afterAssistant.history[1].parts.map((part) => part.type),
    ["text", "data-compaction"],
  );

  const afterUser = foldStateTimeline(
    [user("u1", "q"), command("cmd-1", "/info")],
    { busy: true },
  );
  assert.equal(afterUser.history.length, 1);
  assert.equal(afterUser.commandInputs.length, 1);
  assert.equal(afterUser.commandInputs[0].beforeMessageIndex, 1);
});

test("updateInlineCommandInMessages updates matching data-command parts in place without mutating inputs", () => {
  const original = [
    {
      id: "assistant:u1",
      role: "assistant",
      parts: [
        { type: "text", text: "before" },
        {
          type: "data-command",
          id: "cmd-1",
          data: {
            inputId: "cmd-1",
            clientMessageId: "local-1",
            command: "/slow",
            status: "accepted",
          },
        },
        { type: "text", text: "after" },
      ],
    },
  ];

  const { messages, updated } = updateInlineCommandInMessages(original, {
    inputId: "cmd-1",
    command: "/slow",
    status: "handled",
    output: "finished",
  });

  assert.equal(updated, true);
  assert.equal(original[0].parts[1].data.status, "accepted");
  assert.deepEqual(messages[0].parts[1].data, {
    inputId: "cmd-1",
    clientMessageId: "local-1",
    command: "/slow",
    status: "handled",
    output: "finished",
  });

  const missed = updateInlineCommandInMessages(messages, {
    inputId: "cmd-missing",
    command: "/nope",
    status: "error",
  });
  assert.equal(missed.updated, false);
  assert.equal(missed.messages, messages);
});
