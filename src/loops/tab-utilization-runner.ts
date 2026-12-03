import { parseHerdrPaneList, parseHumanPaneIds, parsePaneSeatMap, parseWorkedAt, parseContextPercent, hasScreenContextReading } from "./tab-utilization-observation.js";
import {
  dispatchNextTabAssignment, reconcileAssignmentReceipts,
  type TabAssignmentInput, type TabCandidateCell, type PendingTabAssignment, type TabUtilizationState,
} from "./tab-utilization.js";

export interface TabUtilizationRunnerDeps {
  listPanes(): Promise<string>;
  readPane(paneId: string): Promise<string>;
  unreadMessages(seat: string): Promise<Array<{ id: string }>>;
  hasStartReceipt(pending: PendingTabAssignment): Promise<boolean>;
  listCells(): Promise<TabCandidateCell[]>;
  postAssignment(input: { seat: string; cell: TabCandidateCell; paneId: string; body: string }): Promise<string>;
  reportFailure(to: string, body: string): Promise<void>;
  state: TabUtilizationState;
  saveState(state: TabUtilizationState): Promise<void>;
  seatPaneMapText: string;
  humanPaneIdsText: string;
  observationConfigError?: string;
  now: () => Date;
  log?: (event: string, data: Record<string, unknown>) => void;
}

function textFromHerdr(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{")) return raw;
  const parsed = JSON.parse(trimmed) as { result?: unknown; error?: { message?: string } };
  if (parsed.error) throw new Error(parsed.error.message ?? "Herdr returned an error");
  const result = parsed.result;
  if (typeof result === "string") return result;
  if (result && typeof result === "object") {
    const record = result as Record<string, unknown>;
    for (const key of ["text", "output", "screen", "content"]) {
      if (typeof record[key] === "string") return record[key] as string;
    }
  }
  return raw;
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const output = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      output[index] = await fn(items[index]!, index);
    }
  });
  await Promise.all(workers);
  return output;
}

function inputForPane(
  pane: ReturnType<typeof parseHerdrPaneList>[number], screenText: string,
  seat: string | undefined, humanIds: Set<string>, unreadMailCount: number,
  now: Date, lastNudgedAtMs: number | undefined,
): TabAssignmentInput {
  const at = parseWorkedAt(screenText, now);
  const screenContext = parseContextPercent(screenText);
  const contextPercent = screenContext === undefined && hasScreenContextReading(screenText) ? undefined
    : pane.contextPercent !== undefined && screenContext !== undefined
    ? pane.contextPercent === screenContext ? screenContext : undefined
    : pane.contextPercent ?? screenContext;
  return {
    paneId: pane.paneId, seat: seat ?? "", agentStatus: pane.agentStatus, screenText,
    isHuman: humanIds.has(pane.paneId), isOp: seat === "OP",
    ...(at ? { lastWorkedAtMs: at.getTime() } : {}), unreadMailCount,
    contextPercent,
    lastNudgedAtMs, nowMs: now.getTime(),
  };
}

export async function runTabUtilizationCycle(deps: TabUtilizationRunnerDeps): Promise<{
  observed: number; measurable: number; assigned?: { seat: string; paneId: string; cellId: string; messageId: string };
  received: string[]; escalated: string[]; errors: string[]; outcome: "ok" | "none" | "failed";
}> {
  const now = deps.now();
  let observed = 0;
  let receiptResult: { received: string[]; escalated: string[]; errors: string[] } = { received: [], escalated: [], errors: [] };
  try {
    receiptResult = await reconcileAssignmentReceipts({
      state: deps.state, nowMs: now.getTime(), hasStartReceipt: deps.hasStartReceipt,
      reportFailure: deps.reportFailure, save: deps.saveState,
    });
    if (receiptResult.errors.length) throw new Error(`receipt lookup incomplete: ${receiptResult.errors.join("; ")}`);
    if (deps.observationConfigError) throw new Error(deps.observationConfigError);
    const panes = parseHerdrPaneList(await deps.listPanes());
    observed = panes.length;
    const seatMap = parsePaneSeatMap(deps.seatPaneMapText);
    const humanIds = parseHumanPaneIds(deps.humanPaneIdsText);
    for (const pane of panes) {
      const mappedSeat = seatMap[pane.paneId];
      if (pane.seat && mappedSeat && pane.seat !== mappedSeat) {
        throw new Error(`Herdr seat conflicts with explicit pane map for ${pane.paneId}`);
      }
    }
    const seatsByPane = panes.map(pane => seatMap[pane.paneId]);
    const uniqueSeats = [...new Set(seatsByPane.filter((seat): seat is string => !!seat && seat !== "OP"))];
    const mailBySeat = new Map<string, Array<{ id: string }>>();
    const observationErrors: string[] = [];
    await Promise.all(uniqueSeats.map(async seat => {
      try { mailBySeat.set(seat, await deps.unreadMessages(seat)); }
      catch (error) { observationErrors.push(`inbox:${seat}:${error instanceof Error ? error.message : String(error)}`); }
    }));
    const screenByPane = await mapLimit(panes, 8, async (pane, index) => {
      const seat = seatsByPane[index];
      if (humanIds.has(pane.paneId) || seat === "OP" || !seat) return "";
      try { return textFromHerdr(await deps.readPane(pane.paneId)); }
      catch (error) {
        observationErrors.push(`pane:${pane.paneId}:${error instanceof Error ? error.message : String(error)}`);
        return "";
      }
    });
    if (observationErrors.length) {
      await deps.reportFailure("OP", `TAB-UTILIZATION-LOOP observation incomplete; assignment skipped: ${observationErrors.join("; ")}`);
      return { observed, measurable: 0, ...receiptResult, outcome: "failed" };
    }
    const inputs = panes.map((pane, index) => {
      const seat = seatsByPane[index];
      const unread = seat ? mailBySeat.get(seat) : undefined;
      return inputForPane(pane, screenByPane[index] ?? "", seat, humanIds,
        unread ? unread.length : Number.NaN, now, deps.state.lastNudgedAtByPane[pane.paneId]);
    });
    const cells = await deps.listCells();
    const dispatch = await dispatchNextTabAssignment({
      observations: inputs, cells, state: deps.state, nowMs: now.getTime(),
      post: deps.postAssignment, save: deps.saveState, reportFailure: deps.reportFailure,
    });
    const measurable = inputs.filter(input => Number.isFinite(input.lastWorkedAtMs)
      && Number.isSafeInteger(input.unreadMailCount) && input.unreadMailCount >= 0).length;
    deps.log?.("tick", {
      observed: panes.length, measurable, mappedSeats: uniqueSeats.length,
      assignedCell: dispatch.cellId, assignedSeat: dispatch.seat,
      received: receiptResult.received, escalated: receiptResult.escalated, receiptErrors: receiptResult.errors,
      outcome: dispatch.outcome, reason: dispatch.reason,
      observations: inputs.map(input => ({
        paneId: input.paneId, seat: input.seat || undefined, agentStatus: input.agentStatus,
        lastWorkedAtMs: input.lastWorkedAtMs,
        unreadMailCount: Number.isFinite(input.unreadMailCount) ? input.unreadMailCount : undefined,
        contextPercent: input.contextPercent,
      })),
    });
    return {
      observed: panes.length, measurable, ...receiptResult,
      ...(dispatch.outcome === "assigned" ? { assigned: {
        seat: dispatch.seat!, paneId: dispatch.paneId!, cellId: dispatch.cellId!, messageId: dispatch.messageId!,
      } } : {}),
      outcome: dispatch.outcome === "failed" ? "failed" : dispatch.outcome === "none" ? "none" : "ok",
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    try { await deps.reportFailure("OP", `TAB-UTILIZATION-LOOP cycle failed closed: ${reason}`); } catch { /* reported in cycle result */ }
    return { observed, measurable: 0, ...receiptResult,
      errors: [...receiptResult.errors, reason], outcome: "failed" };
  }
}

export function parseState(raw: string | undefined): TabUtilizationState {
  if (!raw) return { lastNudgedAtByPane: {}, pendingByCell: {} };
  const value = JSON.parse(raw) as Partial<TabUtilizationState>;
  if (!value.lastNudgedAtByPane || typeof value.lastNudgedAtByPane !== "object"
    || !value.pendingByCell || typeof value.pendingByCell !== "object") throw new Error("invalid tab utilization state");
  return value as TabUtilizationState;
}
