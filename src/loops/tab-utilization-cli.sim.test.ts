import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openMsgStore } from "../msg/msg-store.js";
import { hasExplicitStartReceipt, parseCells, parseMessages, withTabUtilizationLock } from "./tab-utilization-cli.js";

test("simulates the installed eln message-list array contract", () => {
  expect(parseMessages(JSON.stringify([{ id: 985, body: "ignored" }, { id: 990 }]))).toEqual([{ id: "985" }, { id: "990" }]);
  expect(() => parseMessages(JSON.stringify([{ id: null }]))).toThrow("invalid id");
  for (const id of ["abc", "-1", "1.5", "0", "9007199254740992"]) {
    expect(() => parseMessages(JSON.stringify([{ id }]))).toThrow("invalid id");
  }
  expect(() => parseMessages('{"unexpected":[]}')).toThrow();
});

test("start receipt requires an explicit reply by the assigned seat", () => {
  const pending = { cellId: "P0-A", seat: "MVP-B", paneId: "w1:p2", messageId: "985", sentAtMs: 1 };
  expect(hasExplicitStartReceipt(pending, [{ from: "MVP-B", body: "START P0-A 02:20 worktree sim" }])).toBe(true);
  expect(hasExplicitStartReceipt(pending, [{ from: "MVP-B", body: "read #985" }])).toBe(false);
  expect(hasExplicitStartReceipt(pending, [{ from: "OP", body: "START P0-A worktree sim" }])).toBe(false);
});

test("a reply-to report in the real message store closes the assignment receipt", () => {
  const dir = mkdtempSync(join(tmpdir(), "tab-utilization-reply-"));
  try {
    const store = openMsgStore(join(dir, "messages.db"));
    try {
      const assignment = store.post({ from: "MVP-B", to: "REL", body: "start P0-A" });
      store.post({ from: "REL", to: "MVP-B", replyTo: assignment.id, kind: "report",
        body: "START P0-A 02:20 worktree sim receipt" });
      const pending = { cellId: "P0-A", seat: "REL", paneId: "w1:p2", messageId: String(assignment.id), sentAtMs: 1 };
      expect(hasExplicitStartReceipt(pending, store.listReplies(assignment.id))).toBe(true);
    } finally { store.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("concurrent ticks serialize through the same durable state lock", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tab-utilization-lock-"));
  try {
    const statePath = join(dir, "tab-utilization.json");
    const order: string[] = [];
    const first = withTabUtilizationLock(statePath, async held => {
      order.push("first-start");
      expect(held()).toBe(true);
      await new Promise(resolve => setTimeout(resolve, 50));
      order.push("first-end");
    });
    const second = withTabUtilizationLock(statePath, async held => {
      expect(held()).toBe(true);
      order.push("second-start");
    });
    await Promise.all([first, second]);
    expect(order).toEqual(["first-start", "first-end", "second-start"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("selects P0 yellow checklist rows and keeps explicit PR links", () => {
  expect(parseCells(JSON.stringify({ items: [
    { id: "a", title: "cell", priority: "P0", status: "yellow", owner: "OP", openPrUrl: "https://github.com/ElanvitalAI/elanous/pull/10" },
    { id: "b", title: "done", priority: "P0", status: "green", owner: "OP" },
  ] }))).toEqual([{ id: "a", title: "cell", priority: "P0", status: "yellow", owner: "OP", openPrUrl: "https://github.com/ElanvitalAI/elanous/pull/10" },
    { id: "b", title: "done", priority: "P0", status: "green", owner: "OP" }]);
  expect(() => parseCells(JSON.stringify({ items: [{ id: "P0", title: "work", status: "yellow", priority: "P0" }] })))
    .toThrow("missing priority or owner");
  expect(() => parseCells(JSON.stringify({ items: [{ id: "P0", title: "work", status: "yellow", owner: "OP" }] })))
    .toThrow("missing priority or owner");
  expect(() => parseCells(JSON.stringify({ items: [{ id: "P0", title: "work", status: "yellow", priority: 0, owner: "OP" }] })))
    .toThrow("invalid checklist row");
  expect(() => parseCells(JSON.stringify({ items: [{ id: "P0", title: "work", status: "yellow", priority: ["P0"], owner: "OP" }] })))
    .toThrow("invalid checklist row");
  expect(() => parseCells(JSON.stringify({ items: [{ id: "P0", title: "work", status: "yellow", priority: "bad", owner: "OP" }] })))
    .toThrow("invalid checklist row");
  expect(() => parseCells(JSON.stringify({ items: [null] }))).toThrow("invalid checklist row");
});
