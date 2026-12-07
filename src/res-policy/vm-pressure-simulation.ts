// VM-PRESSURE-AUTOSTART: isolated decision model only. No cloud actuator or production scheduler.
export type Host = string;
export interface Input {
  nowMs: number;
  pregateWaitMinutes: number;
  loadRatio?: number;
  loadHighMinutes?: number;
  landingQueue: number;
  idleHands: number;
  freeGateSlots: number;
  /** Eligible fixture hosts, in preferred order. */
  hostPriority: readonly Host[];
  stopped: readonly Host[];
  approvedDailyCapUsd?: number;
  spentTodayUsd: number;
  hourlyUsd: Partial<Record<Host, number>>;
}
export interface State {
  running?: { host: Host; startedAt: number; reason: string; hourlyUsd: number; clearSince?: number };
  ledger: readonly { action: 'start' | 'stop'; host: Host; at: number; costUsd: number; reason: string }[];
  handoff?: string;
}
export const emptyState = (): State => ({ ledger: [] });
export function reason(input: Input): string | undefined {
  if (input.pregateWaitMinutes > 10) return `pregate wait ${input.pregateWaitMinutes} min`;
  if ((input.loadRatio ?? 0) > 0.8 && (input.loadHighMinutes ?? 0) >= 10) return 'high host load for 10 min';
  if (input.landingQueue > 15) return `landing queue ${input.landingQueue}`;
  if (input.idleHands > 0 && input.freeGateSlots === 0) return 'idle hands and no free gate slots';
  return undefined;
}
/** One serialized simulation tick; callers must persist state before scheduling another tick. */
export function tick(state: State, input: Input): State {
  const why = reason(input);
  if (!Number.isFinite(input.nowMs)) throw new Error('invalid clock');
  if (state.running) {
    const run = state.running;
    if (input.nowMs < run.startedAt || (run.clearSince !== undefined && input.nowMs < run.clearSince)) throw new Error('clock moved backwards');
    if (why) return { ...state, running: { ...run, clearSince: undefined } };
    if (run.clearSince === undefined) return { ...state, running: { ...run, clearSince: input.nowMs } };
    if (input.nowMs - run.clearSince < 30 * 60_000) return state;
    const costUsd = (input.nowMs - run.startedAt) / 3_600_000 * run.hourlyUsd;
    return { ledger: [...state.ledger, { action: 'stop', host: run.host, at: input.nowMs, costUsd, reason: run.reason }] };
  }
  if (!why) return { ...state, handoff: undefined };
  const host = input.hostPriority.find(host => input.stopped.includes(host));
  if (!host) return { ...state, handoff: 'RES: no eligible VM is stopped' };
  const cap = input.approvedDailyCapUsd, rate = input.hourlyUsd[host], spent = input.spentTodayUsd;
  if (cap === undefined || !Number.isFinite(cap) || cap <= 0 || rate === undefined || !Number.isFinite(rate) || rate <= 0 || !Number.isFinite(spent) || spent < 0 || spent + rate * 2 > cap) {
    return { ...state, handoff: `RES: cost evidence or approval missing, or cap exceeded (${host}, ${why})` };
  }
  return { running: { host, startedAt: input.nowMs, reason: why, hourlyUsd: rate }, ledger: [...state.ledger, { action: 'start', host, at: input.nowMs, costUsd: 0, reason: why }] };
}
/** Board ⑦ projection of simulation state, not wired to the real board. */
export function boardLine(state: State): string {
  const run = state.running;
  const last = state.ledger.at(-1);
  return run ? `⑦ VM ${run.host} · ${run.reason} · $${run.hourlyUsd.toFixed(2)}/h` : last ? `⑦ VM ${last.host} stopped · ${last.reason} · $${last.costUsd.toFixed(2)}` : `⑦ No VM${state.handoff ? ` · ${state.handoff}` : ''}`;
}
