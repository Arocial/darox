import assert from "node:assert/strict";
import { test } from "node:test";

const {
  RECONNECT_PILL_GRACE_MS,
  canEditDraft,
  canMutateChat,
  deriveConnectionPhase,
  isPreservedBusy,
  shouldShowConnectionPill,
} = await import("../components/darox-ui/chat-connection-state.ts");

test("deriveConnectionPhase prioritizes connected, unloaded, replaced, offline, reconnecting", () => {
  assert.equal(
    deriveConnectionPhase({
      connected: true,
      unloaded: true,
      replaced: true,
      online: false,
    }),
    "connected",
  );
  assert.equal(
    deriveConnectionPhase({
      connected: false,
      unloaded: true,
      replaced: true,
      online: false,
    }),
    "unloaded",
  );
  assert.equal(
    deriveConnectionPhase({
      connected: false,
      unloaded: false,
      replaced: true,
      online: false,
    }),
    "replaced",
  );
  assert.equal(
    deriveConnectionPhase({
      connected: false,
      unloaded: false,
      replaced: false,
      online: false,
    }),
    "offline",
  );
  assert.equal(
    deriveConnectionPhase({
      connected: false,
      unloaded: false,
      replaced: false,
      online: true,
    }),
    "reconnecting",
  );
});

test("shouldShowConnectionPill applies a grace period only to transient reconnecting", () => {
  assert.ok(RECONNECT_PILL_GRACE_MS > 0);
  assert.equal(
    shouldShowConnectionPill({
      phase: "connected",
      graceElapsed: true,
      revealRequested: true,
    }),
    false,
  );
  assert.equal(
    shouldShowConnectionPill({
      phase: "reconnecting",
      graceElapsed: false,
      revealRequested: false,
    }),
    false,
  );
  assert.equal(
    shouldShowConnectionPill({
      phase: "reconnecting",
      graceElapsed: true,
      revealRequested: false,
    }),
    true,
  );
  assert.equal(
    shouldShowConnectionPill({
      phase: "reconnecting",
      graceElapsed: false,
      revealRequested: true,
    }),
    true,
  );
  for (const phase of ["offline", "replaced", "unloaded"]) {
    assert.equal(
      shouldShowConnectionPill({
        phase,
        graceElapsed: false,
        revealRequested: false,
      }),
      true,
    );
  }
});

test("isPreservedBusy retains busy state across transient disconnects but not connected or unloaded", () => {
  assert.equal(
    isPreservedBusy({ phase: "reconnecting", lastKnownBusy: true }),
    true,
  );
  assert.equal(
    isPreservedBusy({ phase: "offline", lastKnownBusy: true }),
    true,
  );
  assert.equal(
    isPreservedBusy({ phase: "replaced", lastKnownBusy: true }),
    true,
  );
  assert.equal(
    isPreservedBusy({ phase: "reconnecting", lastKnownBusy: false }),
    false,
  );
  assert.equal(
    isPreservedBusy({ phase: "connected", lastKnownBusy: true }),
    false,
  );
  assert.equal(
    isPreservedBusy({ phase: "unloaded", lastKnownBusy: true }),
    false,
  );
});

test("draft editing stays available during disconnects while chat mutations require connection", () => {
  for (const phase of ["reconnecting", "offline", "replaced"]) {
    assert.equal(canEditDraft({ phase, agentStatus: "active" }), true);
    assert.equal(canMutateChat({ phase, agentStatus: "active" }), false);
  }
  assert.equal(
    canEditDraft({ phase: "connected", agentStatus: "active" }),
    true,
  );
  assert.equal(
    canMutateChat({ phase: "connected", agentStatus: "active" }),
    true,
  );
  assert.equal(
    canEditDraft({ phase: "unloaded", agentStatus: "active" }),
    false,
  );
  assert.equal(
    canMutateChat({ phase: "unloaded", agentStatus: "active" }),
    false,
  );
  assert.equal(
    canEditDraft({ phase: "connected", agentStatus: "closed" }),
    false,
  );
  assert.equal(
    canMutateChat({ phase: "connected", agentStatus: "closed" }),
    false,
  );
});
