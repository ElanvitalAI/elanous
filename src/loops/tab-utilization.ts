import { fileURLToPath } from "node:url";
import { readGraphFile } from "../graph-v2/graph-document.js";
import { parseTabUtilizationPolicy } from "../graph-v2/tab-utilization-policy.js";

export interface TabCandidateCell {
  id: string;
  title: string;
  priority: string;
  status: string;
  owner: string;
  openPrUrl?: string;
}
export interface TabAssignmentInput {
  paneId: string;
  seat: string;
  agentStatus: string;
  screenText: string;
  isHuman: boolean;
  isOp: boolean;
  lastWorkedAtMs?: number;
  unreadMailCount: number;
  contextPercent?: number;
  lastNudgedAtMs?: number;
  candidateCell?: TabCandidateCell;
  nowMs: number;
}
export interface TabAssignmentDecision {
  action: "assign" | "skip" | "none";
  reason: string;
  paneId: string;
  seat: string;
  cellId?: string;
  cellTitle?: string;
  openPrUrl?: string;
  observation: {
    lastWorkedAtMs?: number;
    unreadMailCount: number;
    contextPercent?: number;
  };
}

export const tabUtilizationPolicy = parseTabUtilizationPolicy(
  readGraphFile(fileURLToPath(new URL("../../graphs/ops/tab-utilization.yaml", import.meta.url))).policy,
);
const MIN_IDLE_MS = tabUtilizationPolicy.min_idle_ms;
const NUDGE_COOLDOWN_MS = tabUtilizationPolicy.nudge_cooldown_ms;
const MAX_CONTEXT_PERCENT = tabUtilizationPolicy.max_context_percent;
const ACTIVE_SCREEN = /esc to interrupt|Working\s*\(/i;

export function decideTabAssignment(input: TabAssignmentInput): TabAssignmentDecision {
  const observation = {
    ...(Number.isFinite(input.lastWorkedAtMs) ? { lastWorkedAtMs: input.lastWorkedAtMs } : {}),
    unreadMailCount: input.unreadMailCount,
    ...(Number.isFinite(input.contextPercent) ? { contextPercent: input.contextPercent } : {}),
  };
  const base = { paneId: input.paneId, seat: input.seat, observation };
  const skip = (reason: string): TabAssignmentDecision => ({ ...base, action: "skip", reason });
  if (input.isOp) return skip("op-pane");
  if (input.isHuman) return skip("human-pane");
  if (!input.seat.trim()) return skip("seat-unmapped");
  const state = input.agentStatus.trim().toLowerCase().replaceAll("_", "-");
  if (state === "working" || state === "busy") return skip("agent-working");
  if (state === "blocked" || state === "needs-approval" || state === "approval-required") return skip("agent-blocked");
  if (ACTIVE_SCREEN.test(input.screenText)) return skip("screen-active");
  if (state !== "unknown" && state !== "idle" && state !== "done") return skip("agent-status-unusable");
  const cell = input.candidateCell;
  if (!cell || cell.priority !== "P0" || cell.status !== "yellow" || (cell.owner !== "OP" && cell.owner !== input.seat)) {
    return { ...base, action: "none", reason: "no-p0-yellow-cell" };
  }
  if (!Number.isSafeInteger(input.unreadMailCount) || input.unreadMailCount < 0) return skip("unread-mail-unmeasured");
  if (input.unreadMailCount > 0) return skip("unread-mail-pending");
  if (!Number.isFinite(input.contextPercent) || input.contextPercent! < 0 || input.contextPercent! > 100) return skip("context-unmeasured");
  if (input.contextPercent! > MAX_CONTEXT_PERCENT) return skip("context-saturated");
  if (!Number.isFinite(input.lastWorkedAtMs)) return skip("activity-unmeasured");
  const idleMs = input.nowMs - input.lastWorkedAtMs!;
  if (idleMs < MIN_IDLE_MS) return skip("recent-work");
  if (input.lastNudgedAtMs !== undefined && input.nowMs - input.lastNudgedAtMs < NUDGE_COOLDOWN_MS) return skip("cooldown");
  return {
    ...base, action: "assign", reason: "eligible-idle-tab", cellId: cell.id, cellTitle: cell.title,
    ...(cell.openPrUrl ? { openPrUrl: cell.openPrUrl } : {}),
  };
}

export interface PendingTabAssignment {
  cellId: string;
  seat: string;
  paneId: string;
  messageId?: string;
  sentAtMs: number;
  receivedAtMs?: number;
  escalatedAtMs?: number;
}
export interface TabUtilizationState {
  lastNudgedAtByPane: Record<string, number>;
  pendingByCell: Record<string, PendingTabAssignment>;
}
export interface DispatchTabAssignmentDeps {
  observations: TabAssignmentInput[];
  cells: TabCandidateCell[];
  state: TabUtilizationState;
  nowMs: number;
  post(input: { seat: string; cell: TabCandidateCell; paneId: string; body: string }): Promise<string>;
  save(state: TabUtilizationState): Promise<void>;
  reportFailure(to: string, body: string): Promise<void>;
}
export interface DispatchTabAssignmentResult {
  outcome: "assigned" | "none" | "failed";
  reason: string;
  seat?: string;
  paneId?: string;
  cellId?: string;
  messageId?: string;
}
function assignmentBody(input: { seat: string; paneId: string; cell: TabCandidateCell }): string {
  const pr = input.cell.openPrUrl ? "\n기존 PR 이어받기: " + input.cell.openPrUrl : "";
  return [
    "🎓 자원·운영 루프 배정: " + input.cell.id + " — " + input.cell.title,
    "받는 자리: " + input.seat + ". P0 yellow 칸을 먼저 claim하고 sim-first로 착수하세요.",
    "대상 Herdr pane: " + input.paneId + ". 이 pane에서만 착수하고 다른 탭은 건드리지 마세요.",
    "착수 뒤 이 우편에 reply-to로 START " + input.cell.id + " 와 시작 시각·worktree·시뮬 근거를 report 우편으로 남겨 주세요.",
    "시험·tsc는 승인된 원격 호스트에서만 실행하고, 운영 cron은 판정 전 설치하지 않습니다.",
  ].join("\n") + pr;
}
export async function dispatchNextTabAssignment(deps: DispatchTabAssignmentDeps): Promise<DispatchTabAssignmentResult> {
  const activeCells = new Set(Object.keys(deps.state.pendingByCell));
  const pendingSeats = new Set(Object.values(deps.state.pendingByCell)
    .filter(pending => pending.receivedAtMs === undefined).map(pending => pending.seat));
  const pendingPanes = new Set(Object.values(deps.state.pendingByCell)
    .filter(pending => pending.receivedAtMs === undefined).map(pending => pending.paneId));
  const candidates = deps.cells
    .filter(cell => cell.priority === "P0" && cell.status === "yellow" && !activeCells.has(cell.id))
    .sort((a, b) => a.id.localeCompare(b.id));
  if (candidates.length === 0) return { outcome: "none", reason: "no-p0-yellow-cell" };

  const eligible: Array<{ input: TabAssignmentInput; cell: TabCandidateCell; idleMs: number }> = [];
  const uncertain: string[] = [];
  for (const input of deps.observations) {
    if (pendingSeats.has(input.seat) || pendingPanes.has(input.paneId)) continue;
    for (const cell of candidates) {
      const decision = decideTabAssignment({ ...input, candidateCell: cell, nowMs: deps.nowMs });
      if (decision.action === "assign") {
        eligible.push({ input, cell, idleMs: deps.nowMs - input.lastWorkedAtMs! });
        break;
      }
      if (["context-unmeasured", "activity-unmeasured", "unread-mail-unmeasured"].includes(decision.reason)) {
        uncertain.push(`${input.paneId}:${decision.reason}`);
      }
    }
  }
  eligible.sort((a, b) => b.idleMs - a.idleMs || a.input.seat.localeCompare(b.input.seat));
  const selected = eligible[0];
  if (!selected && uncertain.length) {
    const reason = `candidate-observation-unmeasured: ${[...new Set(uncertain)].join(",")}`;
    try { await deps.reportFailure("OP", `TAB-UTILIZATION-LOOP ${reason}`); }
    catch { /* failed result remains visible */ }
    return { outcome: "failed", reason };
  }
  if (!selected) return { outcome: "none", reason: "no-eligible-idle-tab" };

  const body = assignmentBody({ seat: selected.input.seat, paneId: selected.input.paneId, cell: selected.cell });
  const pending: PendingTabAssignment = {
    cellId: selected.cell.id, seat: selected.input.seat, paneId: selected.input.paneId,
    sentAtMs: deps.nowMs,
  };
  try {
    deps.state.lastNudgedAtByPane[selected.input.paneId] = deps.nowMs;
    deps.state.pendingByCell[selected.cell.id] = pending;
    await deps.save(deps.state);
  } catch (error) {
    delete deps.state.pendingByCell[selected.cell.id];
    delete deps.state.lastNudgedAtByPane[selected.input.paneId];
    const reason = `assignment-reservation-failed: ${error instanceof Error ? error.message : String(error)}`;
    try { await deps.reportFailure("OP", `TAB-UTILIZATION-LOOP ${reason} for ${selected.cell.id}`); }
    catch { /* failed result remains visible to the caller */ }
    return { outcome: "failed", reason };
  }
  try {
    const messageId = await deps.post({ seat: selected.input.seat, cell: selected.cell, paneId: selected.input.paneId, body });
    if (!messageId.trim()) throw new Error("assignment post returned no message id");
    pending.messageId = messageId;
    await deps.save(deps.state);
    return { outcome: "assigned", reason: "assignment-posted", seat: pending.seat, paneId: pending.paneId,
      cellId: pending.cellId, messageId };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    try { await deps.reportFailure("OP", "TAB-UTILIZATION-LOOP assignment post uncertain for " + selected.cell.id + " to " + selected.input.seat + ": " + reason); }
    catch { /* the caller also records the failed escalation */ }
    return { outcome: "failed", reason: "assignment-post-failed" };
  }
}
export interface ReconcileAssignmentReceiptsDeps {
  state: TabUtilizationState;
  nowMs: number;
  hasStartReceipt(pending: PendingTabAssignment): Promise<boolean>;
  reportFailure(to: string, body: string): Promise<void>;
  save(state: TabUtilizationState): Promise<void>;
}
export async function reconcileAssignmentReceipts(deps: ReconcileAssignmentReceiptsDeps): Promise<{ received: string[]; escalated: string[]; errors: string[] }> {
  const received: string[] = [], escalated: string[] = [], errors: string[] = [];
  for (const pending of Object.values(deps.state.pendingByCell)) {
    if (pending.receivedAtMs !== undefined) continue;
    let confirmed = false;
    let lookupFailed = false;
    try { confirmed = !!pending.messageId && await deps.hasStartReceipt(pending); }
    catch (error) {
      lookupFailed = true;
      const reason = `${pending.cellId}:${error instanceof Error ? error.message : String(error)}`;
      errors.push(reason);
      try { await deps.reportFailure("OP", `TAB-UTILIZATION-LOOP receipt lookup failed: ${reason}`); }
      catch { /* error remains in result */ }
    }
    if (confirmed) {
      pending.receivedAtMs = deps.nowMs;
      received.push(pending.cellId);
    } else if (pending.escalatedAtMs === undefined && deps.nowMs - pending.sentAtMs >= NUDGE_COOLDOWN_MS) {
      try {
        await deps.reportFailure("OP", "TAB-UTILIZATION-LOOP no explicit start receipt: " + pending.cellId + " to " + pending.seat + " (" + (pending.messageId ?? "post-uncertain") + ")" + (lookupFailed ? "; receipt lookup unavailable" : ""));
      } catch (error) {
        errors.push(`${pending.cellId}:escalation-post-failed:${error instanceof Error ? error.message : String(error)}`);
        continue;
      }
      pending.escalatedAtMs = deps.nowMs;
      escalated.push(pending.cellId);
    }
  }
  if (received.length || escalated.length) await deps.save(deps.state);
  return { received, escalated, errors };
}
