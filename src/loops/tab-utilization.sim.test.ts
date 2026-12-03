import { expect, test } from "bun:test";
import { decideTabAssignment, dispatchNextTabAssignment, reconcileAssignmentReceipts,
  type TabAssignmentInput, type TabCandidateCell, type TabUtilizationState } from "./tab-utilization.js";

const NOW = Date.parse("2026-11-11T10:00:00.000Z");
const CELL: TabCandidateCell = { id: "OP-P0-EXAMPLE", title: "P0 yellow work", priority: "P0", status: "yellow", owner: "OP" };
function observation(overrides: Partial<TabAssignmentInput> = {}): TabAssignmentInput {
  return {
    paneId: "w1:p2", seat: "MVP-B", agentStatus: "unknown", screenText: "Worked for • 9:40 AM",
    isHuman: false, isOp: false, lastWorkedAtMs: NOW - 20 * 60_000,
    unreadMailCount: 0, contextPercent: 42, lastNudgedAtMs: undefined, candidateCell: CELL,
    nowMs: NOW, ...overrides,
  };
}

test("S1 unknown-idle sim assigns an available P0 yellow cell and keeps observation fields", () => {
  expect(decideTabAssignment(observation())).toMatchObject({
    action: "assign", reason: "eligible-idle-tab", paneId: "w1:p2", seat: "MVP-B",
    cellId: "OP-P0-EXAMPLE",
    observation: { lastWorkedAtMs: NOW - 20 * 60_000, unreadMailCount: 0, contextPercent: 42 },
  });
});

test("unknown pane whose screen shows an active turn is never woken", () => {
  expect(decideTabAssignment(observation({ screenText: "esc to interrupt" })))
    .toMatchObject({ action: "skip", reason: "screen-active" });
  expect(decideTabAssignment(observation({ screenText: "Working (tool call)" })))
    .toMatchObject({ action: "skip", reason: "screen-active" });
  expect(decideTabAssignment(observation({ agentStatus: "idle", screenText: "esc to interrupt" })).reason).toBe("screen-active");
  expect(decideTabAssignment(observation({ agentStatus: "done", screenText: "Working (tool call)" })).reason).toBe("screen-active");
});

test("working, blocked, OP, and human panes are excluded", () => {
  expect(decideTabAssignment(observation({ agentStatus: "working" })).reason).toBe("agent-working");
  expect(decideTabAssignment(observation({ agentStatus: "blocked" })).reason).toBe("agent-blocked");
  expect(decideTabAssignment(observation({ isOp: true })).reason).toBe("op-pane");
  expect(decideTabAssignment(observation({ isHuman: true })).reason).toBe("human-pane");
  expect(decideTabAssignment(observation({ seat: "" })).reason).toBe("seat-unmapped");
});

test("pending unread mail takes precedence over a new cell assignment", () => {
  expect(decideTabAssignment(observation({ unreadMailCount: 1 })))
    .toMatchObject({ action: "skip", reason: "unread-mail-pending" });
});

test("15-minute idle threshold, per-pane cooldown, and missing activity fail closed", () => {
  expect(decideTabAssignment(observation({ lastWorkedAtMs: NOW - 14 * 60_000 })).reason).toBe("recent-work");
  expect(decideTabAssignment(observation({ lastNudgedAtMs: NOW - 14 * 60_000 })).reason).toBe("cooldown");
  expect(decideTabAssignment(observation({ lastWorkedAtMs: undefined })).reason).toBe("activity-unmeasured");
  expect(decideTabAssignment(observation({ contextPercent: undefined })).reason).toBe("context-unmeasured");
  expect(decideTabAssignment(observation({ contextPercent: 81 })).reason).toBe("context-saturated");
  expect(decideTabAssignment(observation({ contextPercent: -1 })).reason).toBe("context-unmeasured");
  expect(decideTabAssignment(observation({ contextPercent: 101 })).reason).toBe("context-unmeasured");
  expect(decideTabAssignment(observation({ agentStatus: "working", contextPercent: undefined })).reason).toBe("agent-working");
});

test("no P0 yellow cell is a visible no-op, and non-P0 cells are not selected", () => {
  expect(decideTabAssignment(observation({ candidateCell: undefined })))
    .toMatchObject({ action: "none", reason: "no-p0-yellow-cell" });
  expect(decideTabAssignment(observation({ candidateCell: { ...CELL, status: "green" } })).reason)
    .toBe("no-p0-yellow-cell");
  expect(decideTabAssignment(observation({ candidateCell: { ...CELL, owner: "REL" }, contextPercent: undefined })).reason)
    .toBe("no-p0-yellow-cell");
});

test("dispatches one eligible P0 cell to the oldest idle tab and records the message receipt key", async () => {
  const state: TabUtilizationState = { lastNudgedAtByPane: {}, pendingByCell: {} };
  const sent: Array<{ seat: string; cellId: string; body: string }> = [];
  const result = await dispatchNextTabAssignment({
    observations: [observation({ paneId: "w1:p2", seat: "MVP-B" }), observation({
      paneId: "w1:p3", seat: "OPT", lastWorkedAtMs: NOW - 40 * 60_000,
    })],
    cells: [{ ...CELL, openPrUrl: "https://example.invalid/pull/123" }],
    state, nowMs: NOW,
    post: async ({ seat, cell, body }) => {
      expect(state.pendingByCell[cell.id]?.messageId).toBeUndefined();
      sent.push({ seat, cellId: cell.id, body }); return "msg-77";
    },
    save: async () => {},
    reportFailure: async () => { throw new Error("failure report not expected"); },
  });
  expect(result).toMatchObject({ outcome: "assigned", seat: "OPT", cellId: CELL.id, messageId: "msg-77" });
  expect(sent).toHaveLength(1);
  expect(sent[0]?.body).toContain("https://example.invalid/pull/123");
  expect(sent[0]?.body).toContain("대상 Herdr pane: w1:p3");
  expect(state.lastNudgedAtByPane["w1:p3"]).toBe(NOW);
  expect(state.pendingByCell[CELL.id]?.messageId).toBe("msg-77");
});

test("two panes of one seat address only the selected idle pane", async () => {
  const sent: string[] = [];
  const result = await dispatchNextTabAssignment({
    observations: [
      observation({ paneId: "w1:p1", seat: "MVP-B", agentStatus: "working", screenText: "Working (tool call)" }),
      observation({ paneId: "w1:p2", seat: "MVP-B" }),
    ],
    cells: [CELL], state: { lastNudgedAtByPane: {}, pendingByCell: {} }, nowMs: NOW,
    post: async ({ paneId, body }) => { expect(paneId).toBe("w1:p2"); sent.push(body); return "985"; },
    save: async () => {}, reportFailure: async () => {},
  });
  expect(result).toMatchObject({ outcome: "assigned", paneId: "w1:p2", seat: "MVP-B" });
  expect(sent).toHaveLength(1);
  expect(sent[0]).toContain("대상 Herdr pane: w1:p2");
  expect(sent[0]).not.toContain("대상 Herdr pane: w1:p1");
});

test("an assignment without a start reply escalates once and an explicit reply records receipt", async () => {
  const state: TabUtilizationState = { lastNudgedAtByPane: {}, pendingByCell: {
    [CELL.id]: { cellId: CELL.id, seat: "MVP-B", paneId: "w1:p2", messageId: "msg-88", sentAtMs: NOW - 16 * 60_000 },
  } };
  const escalations: string[] = [];
  const first = await reconcileAssignmentReceipts({
    state, nowMs: NOW, hasStartReceipt: async () => false,
    reportFailure: async (_to, body) => { escalations.push(body); },
    save: async () => {},
  });
  expect(first.escalated).toEqual([CELL.id]);
  const second = await reconcileAssignmentReceipts({
    state, nowMs: NOW + 60_000, hasStartReceipt: async () => false,
    reportFailure: async (_to, body) => { escalations.push(body); },
    save: async () => {},
  });
  expect(second.escalated).toEqual([]);
  expect(escalations).toHaveLength(1);
  await reconcileAssignmentReceipts({
    state, nowMs: NOW + 2 * 60_000, hasStartReceipt: async () => true,
    reportFailure: async () => { throw new Error("no escalation expected"); },
    save: async () => {},
  });
  expect(state.pendingByCell[CELL.id]?.receivedAtMs).toBe(NOW + 2 * 60_000);
});

test("an uncertain post keeps its durable reservation and cannot reassign the same cell", async () => {
  const state: TabUtilizationState = { lastNudgedAtByPane: {}, pendingByCell: {} };
  const saved: TabUtilizationState[] = [];
  const deps = {
    observations: [observation()], cells: [CELL], state, nowMs: NOW,
    post: async () => { throw new Error("transport uncertain"); },
    save: async (value: TabUtilizationState) => { saved.push(structuredClone(value)); },
    reportFailure: async () => {},
  };
  expect((await dispatchNextTabAssignment(deps)).outcome).toBe("failed");
  expect(saved[0]?.pendingByCell[CELL.id]).toMatchObject({ cellId: CELL.id, seat: "MVP-B" });
  expect((await dispatchNextTabAssignment(deps)).reason).toBe("no-p0-yellow-cell");
});

test("a post followed by state-save failure leaves a durable reservation for recovery", async () => {
  const state: TabUtilizationState = { lastNudgedAtByPane: {}, pendingByCell: {} };
  const durable: TabUtilizationState[] = [];
  let saveCalls = 0;
  const deps = {
    observations: [observation()], cells: [CELL], state, nowMs: NOW,
    post: async () => "985",
    save: async (value: TabUtilizationState) => {
      saveCalls++;
      if (saveCalls > 1) throw new Error("disk failed after post");
      durable.push(structuredClone(value));
    },
    reportFailure: async () => {},
  };
  expect((await dispatchNextTabAssignment(deps)).outcome).toBe("failed");
  expect(durable[0]?.pendingByCell[CELL.id]?.messageId).toBeUndefined();
  expect((await dispatchNextTabAssignment(deps)).reason).toBe("no-p0-yellow-cell");
});

test("a seat with an unconfirmed assignment cannot receive another P0 cell", async () => {
  const state: TabUtilizationState = { lastNudgedAtByPane: {}, pendingByCell: {
    "P0-OLD": { cellId: "P0-OLD", seat: "MVP-B", paneId: "w1:p9", messageId: "985", sentAtMs: NOW - 60_000 },
  } };
  let posted = 0;
  const result = await dispatchNextTabAssignment({
    observations: [observation()], cells: [CELL], state, nowMs: NOW,
    post: async () => { posted++; return "990"; }, save: async () => {}, reportFailure: async () => {},
  });
  expect(result).toMatchObject({ outcome: "none", reason: "no-eligible-idle-tab" });
  expect(posted).toBe(0);
});

test("only unmeasured candidate observations produce a failed outcome", async () => {
  const state: TabUtilizationState = { lastNudgedAtByPane: {}, pendingByCell: {} };
  const failures: string[] = [];
  const deps = {
    cells: [CELL], state, nowMs: NOW, post: async () => "990", save: async () => {},
    reportFailure: async (_to: string, body: string) => { failures.push(body); },
  };
  expect(await dispatchNextTabAssignment({ ...deps, observations: [observation({ contextPercent: undefined })] }))
    .toMatchObject({ outcome: "failed", reason: "candidate-observation-unmeasured: w1:p2:context-unmeasured" });
  expect(await dispatchNextTabAssignment({ ...deps, observations: [observation({ lastWorkedAtMs: undefined })] }))
    .toMatchObject({ outcome: "failed", reason: "candidate-observation-unmeasured: w1:p2:activity-unmeasured" });
  expect(failures).toHaveLength(2);
});

test("one receipt lookup failure does not hide another pending escalation", async () => {
  const state: TabUtilizationState = { lastNudgedAtByPane: {}, pendingByCell: {
    "P0-BROKEN": { cellId: "P0-BROKEN", seat: "MVP-B", paneId: "w1:p1", messageId: "985", sentAtMs: NOW - 16 * 60_000 },
    "P0-OVERDUE": { cellId: "P0-OVERDUE", seat: "REL", paneId: "w1:p2", messageId: "986", sentAtMs: NOW - 16 * 60_000 },
  } };
  const reports: string[] = [];
  const result = await reconcileAssignmentReceipts({
    state, nowMs: NOW,
    hasStartReceipt: async pending => {
      if (pending.cellId === "P0-BROKEN") throw new Error("message store unavailable");
      return false;
    },
    reportFailure: async (_to, body) => { reports.push(body); }, save: async () => {},
  });
  expect(result.errors[0]).toContain("P0-BROKEN");
  expect(result.escalated).toEqual(["P0-BROKEN", "P0-OVERDUE"]);
  expect(reports).toHaveLength(3);
  expect(reports.some(body => body.includes("P0-BROKEN") && body.includes("receipt lookup unavailable"))).toBe(true);
});

test("repeated receipt lookup failures still escalate an overdue assignment once", async () => {
  const state: TabUtilizationState = { lastNudgedAtByPane: {}, pendingByCell: {
    [CELL.id]: { cellId: CELL.id, seat: "MVP-B", paneId: "w1:p2", messageId: "985", sentAtMs: NOW - 16 * 60_000 },
  } };
  const reports: string[] = [];
  const deps = {
    state, hasStartReceipt: async () => { throw new Error("message store unavailable"); },
    reportFailure: async (_to: string, body: string) => { reports.push(body); }, save: async () => {},
  };
  const first = await reconcileAssignmentReceipts({ ...deps, nowMs: NOW });
  const second = await reconcileAssignmentReceipts({ ...deps, nowMs: NOW + 60_000 });
  expect(first.escalated).toEqual([CELL.id]);
  expect(second.escalated).toEqual([]);
  expect(reports.filter(body => body.includes("no explicit start receipt"))).toHaveLength(1);
  expect(reports.filter(body => body.includes("receipt lookup failed"))).toHaveLength(2);
});

test("one escalation post failure leaves its pending retryable and does not block the next", async () => {
  const state: TabUtilizationState = { lastNudgedAtByPane: {}, pendingByCell: {
    "P0-FIRST": { cellId: "P0-FIRST", seat: "MVP-B", paneId: "w1:p1", messageId: "985", sentAtMs: NOW - 16 * 60_000 },
    "P0-SECOND": { cellId: "P0-SECOND", seat: "REL", paneId: "w1:p2", messageId: "986", sentAtMs: NOW - 16 * 60_000 },
  } };
  const result = await reconcileAssignmentReceipts({
    state, nowMs: NOW, hasStartReceipt: async () => false,
    reportFailure: async (_to, body) => { if (body.includes("P0-FIRST")) throw new Error("mail unavailable"); },
    save: async () => {},
  });
  expect(result.errors[0]).toContain("P0-FIRST:escalation-post-failed");
  expect(result.escalated).toEqual(["P0-SECOND"]);
  expect(state.pendingByCell["P0-FIRST"]?.escalatedAtMs).toBeUndefined();
});
