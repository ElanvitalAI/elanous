import { expect, test } from "bun:test";
import { runTabUtilizationCycle } from "./tab-utilization-runner.js";
import { parseCells } from "./tab-utilization-cli.js";
import { type TabCandidateCell, type TabUtilizationState } from "./tab-utilization.js";

const NOW = new Date(2026, 10, 11, 10, 0, 0);
const cell: TabCandidateCell = { id: "OP-P0", title: "available work", priority: "P0", status: "yellow", owner: "OP" };

test("simulates Herdr inventory to dispatch without reading OP or unmapped panes", async () => {
  const state: TabUtilizationState = { lastNudgedAtByPane: {}, pendingByCell: {} };
  const readIds: string[] = [];
  const sent: Array<{ seat: string; cell: TabCandidateCell; body: string }> = [];
  let saved = 0;
  const result = await runTabUtilizationCycle({
    listPanes: async () => JSON.stringify({ result: { panes: [
      { pane_id: "w1:p2", agent_status: "unknown", terminal_title: "MVP-B" },
      { pane_id: "w1:p1", agent_status: "idle", seat: "OP", terminal_title: "OP" },
      { pane_id: "w1:p3", agent_status: "idle", terminal_title: "unmapped" },
    ] } }),
    readPane: async paneId => {
      readIds.push(paneId);
      return "Worked for • 9:40 AM\nContext window: 42% used";
    },
    unreadMessages: async seat => seat === "MVP-B" ? [] : [{ id: "mail-1" }],
    hasStartReceipt: async () => false,
    listCells: async () => [cell],
    postAssignment: async input => { sent.push(input); return "mail-2"; },
    reportFailure: async () => { throw new Error("no failure expected"); },
    state, saveState: async () => { saved++; },
    seatPaneMapText: "MVP-B w1:p2\nOP w1:p1",
    humanPaneIdsText: "",
    now: () => NOW,
  });
  expect(result).toMatchObject({ observed: 3, assigned: { seat: "MVP-B", paneId: "w1:p2", cellId: "OP-P0", messageId: "mail-2" } });
  expect(readIds).toEqual(["w1:p2"]);
  expect(sent).toHaveLength(1);
  expect(sent[0]?.body).toContain("P0 yellow");
  expect(saved).toBe(2);
  expect(state.lastNudgedAtByPane["w1:p2"]).toBe(NOW.getTime());
});

test("latest screen context saturates an otherwise idle pane", async () => {
  let posted = 0;
  const result = await runTabUtilizationCycle({
    listPanes: async () => JSON.stringify({ result: { panes: [{ pane_id: "w1:p2", agent_status: "idle" }] } }),
    readPane: async () => "Context 15%\nold output\nWorked for • 9:40 AM\nContext 99%",
    unreadMessages: async () => [], hasStartReceipt: async () => false, listCells: async () => [cell],
    postAssignment: async () => { posted++; return "985"; }, reportFailure: async () => {},
    state: { lastNudgedAtByPane: {}, pendingByCell: {} }, saveState: async () => {},
    seatPaneMapText: "MVP-B w1:p2", humanPaneIdsText: "", now: () => NOW,
  });
  expect(posted).toBe(0);
  expect(result.outcome).toBe("none");
});

test("conflicting Herdr list and screen context fails before assignment", async () => {
  let posted = 0;
  const result = await runTabUtilizationCycle({
    listPanes: async () => JSON.stringify({ result: { panes: [
      { pane_id: "w1:p2", agent_status: "idle", context_percent: 15 },
    ] } }),
    readPane: async () => "Worked for • 9:40 AM\nContext 99%",
    unreadMessages: async () => [], hasStartReceipt: async () => false, listCells: async () => [cell],
    postAssignment: async () => { posted++; return "985"; }, reportFailure: async () => {},
    state: { lastNudgedAtByPane: {}, pendingByCell: {} }, saveState: async () => {},
    seatPaneMapText: "MVP-B w1:p2", humanPaneIdsText: "", now: () => NOW,
  });
  expect(posted).toBe(0);
  expect(result.outcome).toBe("failed");
});

test("invalid screen context cannot fall back to a low Herdr list value", async () => {
  let posted = 0;
  const result = await runTabUtilizationCycle({
    listPanes: async () => JSON.stringify({ result: { panes: [
      { pane_id: "w1:p2", agent_status: "idle", context_percent: 15 },
    ] } }),
    readPane: async () => "Worked for • 9:40 AM\nContext 120%",
    unreadMessages: async () => [], hasStartReceipt: async () => false, listCells: async () => [cell],
    postAssignment: async () => { posted++; return "985"; }, reportFailure: async () => {},
    state: { lastNudgedAtByPane: {}, pendingByCell: {} }, saveState: async () => {},
    seatPaneMapText: "MVP-B w1:p2", humanPaneIdsText: "", now: () => NOW,
  });
  expect(posted).toBe(0);
  expect(result.outcome).toBe("failed");
});

test("negative screen context cannot become a low positive value", async () => {
  let posted = 0;
  const result = await runTabUtilizationCycle({
    listPanes: async () => JSON.stringify({ result: { panes: [{ pane_id: "w1:p2", agent_status: "idle" }] } }),
    readPane: async () => "Worked for • 9:40 AM\n-1% context",
    unreadMessages: async () => [], hasStartReceipt: async () => false, listCells: async () => [cell],
    postAssignment: async () => { posted++; return "985"; }, reportFailure: async () => {},
    state: { lastNudgedAtByPane: {}, pendingByCell: {} }, saveState: async () => {},
    seatPaneMapText: "MVP-B w1:p2", humanPaneIdsText: "", now: () => NOW,
  });
  expect(posted).toBe(0);
  expect(result.outcome).toBe("failed");
});

test("latest negative context invalidates an earlier valid reading", async () => {
  let posted = 0;
  const result = await runTabUtilizationCycle({
    listPanes: async () => JSON.stringify({ result: { panes: [{ pane_id: "w1:p2", agent_status: "idle" }] } }),
    readPane: async () => "Context 15%\nWorked for • 9:40 AM\n-1% context",
    unreadMessages: async () => [], hasStartReceipt: async () => false, listCells: async () => [cell],
    postAssignment: async () => { posted++; return "985"; }, reportFailure: async () => {},
    state: { lastNudgedAtByPane: {}, pendingByCell: {} }, saveState: async () => {},
    seatPaneMapText: "MVP-B w1:p2", humanPaneIdsText: "", now: () => NOW,
  });
  expect(posted).toBe(0);
  expect(result.outcome).toBe("failed");
});

test("Herdr seat conflict with protected mapping fails before screen read", async () => {
  let reads = 0;
  const result = await runTabUtilizationCycle({
    listPanes: async () => JSON.stringify({ result: { panes: [
      { pane_id: "w1:p1", agent_status: "idle", seat: "OP" },
    ] } }),
    readPane: async () => { reads++; return "Context 15%"; },
    unreadMessages: async () => [], hasStartReceipt: async () => false, listCells: async () => [cell],
    postAssignment: async () => "985", reportFailure: async () => {},
    state: { lastNudgedAtByPane: {}, pendingByCell: {} }, saveState: async () => {},
    seatPaneMapText: "MVP-B w1:p1", humanPaneIdsText: "", now: () => NOW,
  });
  expect(reads).toBe(0);
  expect(result.outcome).toBe("failed");
  expect(result.errors[0]).toContain("Herdr seat conflicts");
});

test("invalid Herdr list context fails before assignment", async () => {
  let posted = 0;
  const result = await runTabUtilizationCycle({
    listPanes: async () => JSON.stringify({ result: { panes: [
      { pane_id: "w1:p2", agent_status: "idle", context_percent: -1 },
    ] } }),
    readPane: async () => "Worked for • 9:40 AM\nContext 15%",
    unreadMessages: async () => [], hasStartReceipt: async () => false, listCells: async () => [cell],
    postAssignment: async () => { posted++; return "985"; }, reportFailure: async () => {},
    state: { lastNudgedAtByPane: {}, pendingByCell: {} }, saveState: async () => {},
    seatPaneMapText: "MVP-B w1:p2", humanPaneIdsText: "", now: () => NOW,
  });
  expect(posted).toBe(0);
  expect(result.outcome).toBe("failed");
});

test("a vanished pane still escalates its pending assignment without an explicit start reply", async () => {
  const state: TabUtilizationState = { lastNudgedAtByPane: {}, pendingByCell: {
    "OP-P0": { cellId: "OP-P0", seat: "MVP-B", paneId: "w1:p2", messageId: "985",
      sentAtMs: NOW.getTime() - 16 * 60_000 },
  } };
  const failures: string[] = [];
  const result = await runTabUtilizationCycle({
    listPanes: async () => JSON.stringify({ result: { panes: [] } }),
    readPane: async () => { throw new Error("no panes"); },
    unreadMessages: async () => [], hasStartReceipt: async () => false,
    listCells: async () => [cell], postAssignment: async () => { throw new Error("unexpected post"); },
    reportFailure: async (_to, body) => { failures.push(body); },
    state, saveState: async () => {}, seatPaneMapText: "", humanPaneIdsText: "", now: () => NOW,
  });
  expect(result.escalated).toEqual(["OP-P0"]);
  expect(failures[0]).toContain("no explicit start receipt");
});

test("fails closed and escalates when an inbox observation is unavailable", async () => {
  const state: TabUtilizationState = { lastNudgedAtByPane: {}, pendingByCell: {
    "OP-P0": { cellId: "OP-P0", seat: "MVP-B", paneId: "w1:p2", messageId: "985",
      sentAtMs: NOW.getTime() - 16 * 60_000 },
  } };
  const failures: string[] = [];
  let posted = 0;
  const result = await runTabUtilizationCycle({
    listPanes: async () => JSON.stringify({ result: { panes: [
      { pane_id: "w1:p2", agent_status: "unknown", terminal_title: "MVP-B" },
    ] } }),
    readPane: async () => "Worked for • 9:40 AM",
    unreadMessages: async () => { throw new Error("mailbox unavailable"); },
    hasStartReceipt: async () => false,
    listCells: async () => [cell],
    postAssignment: async () => { posted++; return "unexpected"; },
    reportFailure: async (_to, body) => { failures.push(body); },
    state, saveState: async () => {}, seatPaneMapText: "MVP-B w1:p2", humanPaneIdsText: "",
    now: () => NOW,
  });
  expect(result.outcome).toBe("failed");
  expect(result.escalated).toEqual(["OP-P0"]);
  expect(posted).toBe(0);
  expect(failures.some(value => value.includes("inbox:MVP-B"))).toBe(true);
});

test("checklist failure does not suppress an overdue pending escalation", async () => {
  const state: TabUtilizationState = { lastNudgedAtByPane: {}, pendingByCell: {
    "OP-P0": { cellId: "OP-P0", seat: "MVP-B", paneId: "w1:p2", messageId: "985",
      sentAtMs: NOW.getTime() - 16 * 60_000 },
  } };
  const failures: string[] = [];
  const result = await runTabUtilizationCycle({
    listPanes: async () => JSON.stringify({ result: { panes: [] } }),
    readPane: async () => "", unreadMessages: async () => [], hasStartReceipt: async () => false,
    listCells: async () => { throw new Error("checklist unavailable"); },
    postAssignment: async () => { throw new Error("unexpected post"); },
    reportFailure: async (_to, body) => { failures.push(body); },
    state, saveState: async () => {}, seatPaneMapText: "", humanPaneIdsText: "", now: () => NOW,
  });
  expect(result.escalated).toEqual(["OP-P0"]);
  expect(failures.some(value => value.includes("checklist unavailable"))).toBe(true);
});

test("missing pane-map files do not suppress an overdue pending escalation", async () => {
  const state: TabUtilizationState = { lastNudgedAtByPane: {}, pendingByCell: {
    "OP-P0": { cellId: "OP-P0", seat: "MVP-B", paneId: "w1:p2", messageId: "985",
      sentAtMs: NOW.getTime() - 16 * 60_000 },
  } };
  const failures: string[] = [];
  const result = await runTabUtilizationCycle({
    listPanes: async () => { throw new Error("must not collect panes"); },
    readPane: async () => "", unreadMessages: async () => [], hasStartReceipt: async () => false,
    listCells: async () => [], postAssignment: async () => "",
    reportFailure: async (_to, body) => { failures.push(body); },
    state, saveState: async () => {}, seatPaneMapText: "", humanPaneIdsText: "",
    observationConfigError: "seat-panes.txt missing", now: () => NOW,
  });
  expect(result.escalated).toEqual(["OP-P0"]);
  expect(failures.some(value => value.includes("seat-panes.txt missing"))).toBe(true);
});

test("malformed human pane map fails before any screen read", async () => {
  let reads = 0;
  const result = await runTabUtilizationCycle({
    listPanes: async () => JSON.stringify({ result: { panes: [{ pane_id: "w1:p1", agent_status: "idle" }] } }),
    readPane: async () => { reads++; return "Worked for • 9:40 AM"; },
    unreadMessages: async () => [], hasStartReceipt: async () => false, listCells: async () => [cell],
    postAssignment: async () => "985", reportFailure: async () => { throw new Error("report also unavailable"); },
    state: { lastNudgedAtByPane: {}, pendingByCell: {} }, saveState: async () => {},
    seatPaneMapText: "MVP-B w1:p1", humanPaneIdsText: "bad-pane-id", now: () => NOW,
  });
  expect(reads).toBe(0);
  expect(result.outcome).toBe("failed");
  expect(result.errors[0]).toContain("invalid human pane id");
});

test("malformed seat pane map fails before any screen read", async () => {
  let reads = 0;
  const result = await runTabUtilizationCycle({
    listPanes: async () => JSON.stringify({ result: { panes: [{ pane_id: "w1:p1", agent_status: "idle" }] } }),
    readPane: async () => { reads++; return "Worked for • 9:40 AM"; },
    unreadMessages: async () => [], hasStartReceipt: async () => false, listCells: async () => [cell],
    postAssignment: async () => "985", reportFailure: async () => {},
    state: { lastNudgedAtByPane: {}, pendingByCell: {} }, saveState: async () => {},
    seatPaneMapText: "OP w1:p1,\nMVP-B w1:p1", humanPaneIdsText: "", now: () => NOW,
  });
  expect(reads).toBe(0);
  expect(result.outcome).toBe("failed");
  expect(result.errors[0]).toContain("invalid seat pane map row");
});

test("malformed checklist CLI JSON fails the cycle rather than returning none", async () => {
  const failures: string[] = [];
  const result = await runTabUtilizationCycle({
    listPanes: async () => JSON.stringify({ result: { panes: [] } }),
    readPane: async () => "", unreadMessages: async () => [], hasStartReceipt: async () => false,
    listCells: async () => parseCells(JSON.stringify({ items: [{ id: "P0", title: "work", status: "yellow", owner: "OP" }] })),
    postAssignment: async () => "985", reportFailure: async (_to, body) => { failures.push(body); },
    state: { lastNudgedAtByPane: {}, pendingByCell: {} }, saveState: async () => {},
    seatPaneMapText: "", humanPaneIdsText: "", now: () => NOW,
  });
  expect(result.outcome).toBe("failed");
  expect(result.errors[0]).toContain("yellow checklist row missing priority or owner");
  expect(failures[0]).toContain("yellow checklist row missing priority or owner");
});

test("array priority in checklist CLI JSON fails the cycle", async () => {
  const result = await runTabUtilizationCycle({
    listPanes: async () => JSON.stringify({ result: { panes: [] } }),
    readPane: async () => "", unreadMessages: async () => [], hasStartReceipt: async () => false,
    listCells: async () => parseCells(JSON.stringify({ items: [
      { id: "P0", title: "work", status: "yellow", priority: ["P0"], owner: "OP" },
    ] })),
    postAssignment: async () => "985", reportFailure: async () => {},
    state: { lastNudgedAtByPane: {}, pendingByCell: {} }, saveState: async () => {},
    seatPaneMapText: "", humanPaneIdsText: "", now: () => NOW,
  });
  expect(result.outcome).toBe("failed");
  expect(result.errors[0]).toContain("invalid checklist row");
});
