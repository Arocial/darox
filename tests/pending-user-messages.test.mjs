import assert from "node:assert/strict";
import { test } from "node:test";
import { updatePendingUserMessages } from "../components/darox-ui/pending-user-messages.ts";

function submit(current, clientMessageId, confirmationDeadline) {
  return updatePendingUserMessages(current, {
    type: "submit",
    item: {
      clientMessageId,
      message: {
        id: clientMessageId,
        role: "user",
        parts: [{ type: "text", text: clientMessageId }],
      },
      confirmationDeadline,
    },
  });
}

test("only expired inputs become unconfirmed, and a late acknowledgement clears its own input", () => {
  const current = submit(submit([], "first", 100), "second", 150);
  assert.equal(
    updatePendingUserMessages(current, { type: "unconfirm", through: 99 }),
    current,
  );

  const timedOut = updatePendingUserMessages(current, {
    type: "unconfirm",
    through: 100,
  });
  assert.equal(timedOut[0].confirmationDeadline, null);
  assert.equal(timedOut[0].message, current[0].message);
  assert.equal(timedOut[1], current[1]);
  assert.deepEqual(
    updatePendingUserMessages(timedOut, {
      type: "remove",
      clientMessageId: "first",
    }),
    [current[1]],
  );
});

test("losing confirmation leaves input copyable without affecting later submissions", () => {
  const current = submit(submit([], "first", 100), "second", 150);
  const unconfirmed = updatePendingUserMessages(current, { type: "unconfirm" });
  assert.deepEqual(
    unconfirmed,
    current.map((item) => ({ ...item, confirmationDeadline: null })),
  );
  assert.equal(
    updatePendingUserMessages(unconfirmed, { type: "unconfirm" }),
    unconfirmed,
  );

  const next = submit(unconfirmed, "third", 200);
  const dismissed = updatePendingUserMessages(next, {
    type: "remove",
    clientMessageId: "second",
  });
  assert.deepEqual(dismissed, [unconfirmed[0], next[2]]);
  assert.equal(dismissed[1].confirmationDeadline, 200);
});
