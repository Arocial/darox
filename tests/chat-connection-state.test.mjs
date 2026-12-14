import assert from "node:assert/strict";
import { test } from "node:test";

const {
  RECONNECT_PILL_GRACE_MS,
  canEditDraft,
  canMutateChat,
  deriveConnectionPhase,
  getConnectionPillView,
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

test("getConnectionPillView separates active reconnecting from retry-ready backoff", () => {
  assert.equal(
    getConnectionPillView({
      phase: "connected",
      preservedBusy: false,
      retrying: false,
    }),
    null,
  );

  assert.deepEqual(
    getConnectionPillView({
      phase: "reconnecting",
      preservedBusy: false,
      retrying: true,
    }),
    {
      icon: "reconnecting",
      label: "Reconnecting…",
      action: null,
      tone: "default",
    },
  );

  assert.deepEqual(
    getConnectionPillView({
      phase: "reconnecting",
      preservedBusy: true,
      retrying: true,
    }),
    {
      icon: "reconnecting",
      label: "Reconnecting · syncing response…",
      action: null,
      tone: "default",
    },
  );

  assert.deepEqual(
    getConnectionPillView({
      phase: "reconnecting",
      preservedBusy: false,
      retrying: false,
    }),
    {
      icon: "disconnected",
      label: "Connection lost",
      action: "retry",
      tone: "default",
    },
  );

  assert.deepEqual(
    getConnectionPillView({
      phase: "reconnecting",
      preservedBusy: true,
      retrying: false,
    }),
    {
      icon: "disconnected",
      label: "Connection lost · response paused",
      action: "retry",
      tone: "default",
    },
  );

  assert.deepEqual(
    getConnectionPillView({
      phase: "replaced",
      preservedBusy: false,
      retrying: true,
    }),
    {
      icon: "replaced",
      label: "Open on another device",
      action: "use-here",
      tone: "warning",
    },
  );

  assert.deepEqual(
    getConnectionPillView({
      phase: "offline",
      preservedBusy: true,
      retrying: false,
    }),
    {
      icon: "offline",
      label: "Offline · response paused",
      action: null,
      tone: "warning",
    },
  );

  assert.deepEqual(
    getConnectionPillView({
      phase: "unloaded",
      preservedBusy: false,
      retrying: false,
    }),
    {
      icon: "unloaded",
      label: "Session unloaded",
      action: null,
      tone: "default",
    },
  );
});
