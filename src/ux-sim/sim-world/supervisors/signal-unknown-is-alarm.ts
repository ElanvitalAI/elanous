/**
 * SIGNAL-UNKNOWN-IS-ALARM-1 — a supervisor signal that is unknown past the
 * policy age is an alarm. The existing stage planner only holds the last cap
 * (`blocked: "no-signal"`). This names that hold as an alarm without changing
 * the cap the planner already chose.
 */
import { planStageCap, queueAgeMinutes, type Stage, type StageCapPlan, type StageCapPolicy, type StageSignal } from "../../../kit/stage-slots/index.js";
import { runHomeostasisCycle, loadHomeostasisPolicy, type CyclePorts } from '../../../kit/coord-homeostasis/live.js';
import type { AgentDump } from '../../../loop-agent/v3/loop-dump.js';
import type { SimWorldScenario } from '../types.js';

// the scene's own fixture trigger row — a named fixture, not a core feature id
const FIXTURE_GRAPH = 'fixture';

export interface SignalAlarm {
  readonly stage: Stage;
  readonly kind: "unknown-signal";
  /** Minutes since the last signal · null when there is no signal at all. */
  readonly ageMin: number | null;
  readonly heldCap: number;
}

export interface SignalAlarmResult {
  readonly plan: StageCapPlan;
  readonly alarm: SignalAlarm | null;
}

export function judgeUnknownSignal(input: {
  now: number;
  stage: Stage;
  policy: StageCapPolicy;
  signals: readonly StageSignal[];
  current: number | null;
  lastChangeAt: number | null;
  laneRoom: number;
  ghShareLeft: number | null;
}): SignalAlarmResult {
  const plan = planStageCap({
    now: input.now,
    stage: input.stage,
    policy: input.policy,
    signals: input.signals,
    current: input.current,
    lastChangeAt: input.lastChangeAt,
    laneRoom: input.laneRoom,
    ghShareLeft: input.ghShareLeft,
  });
  if (plan.blocked !== "no-signal") return { plan, alarm: null };
  const latest = input.signals.at(-1);
  const ageMin = latest === undefined ? null : queueAgeMinutes(input.now, new Date(latest.at).toISOString())[0] ?? null;
  return {
    plan,
    alarm: {
      stage: input.stage,
      kind: "unknown-signal",
      ageMin,
      heldCap: plan.cap,
    },
  };
}

export async function runSignalUnknownScene(root: string, start: Date) {
  const policy = loadHomeostasisPolicy();
  const grace = policy.unknownAlarmMin;
  let missing = true;
  const cards: string[] = [];
  const dump = (): AgentDump => ({
    v: 1, kind: 'loop', at: start.toISOString(), sinceMin: policy.windowMin,
    identity: { id: 'fixture', address: 'FIXTURE', name: 'fixture', host: '', space: 'OP', l0: 'OP',
      rank: null, level: 'live', levelBy: 'yaml', liveness: 'alive', lastTickAt: null,
      lastTickAgeMin: missing ? null : 0, cadenceMin: policy.windowMin, staleAfterMin: policy.windowMin,
      refused: null, rightsProfile: null, llm: { voiceModel: null, turnsPerHour: null, modelsUsed: [] } },
    triggers: [{ graphId: FIXTURE_GRAPH, stage: 'live', lastStatus: null, lastAt: null, lastWindow: null, schedule: '', fires: [] }], timeline: [],
    counts: { acted: 1, refused: 0, denied: 0, failed: 0, deferred: 0, execs: 0, execFailed: 0 },
    lastAction: null, lastTick: null, childRuns: null, scale: null,
    inbox: { unread: 0, ledgerUnread: 0, oldestUnreadMin: null, answered: 0, escalated: 0, unreadRows: [], sent: [], bus: [] },
    kpi: { lines: missing ? [] : [{ line: 'fixture', ok: true }], breached: false, trend: { first: null, last: null, n: 0, dir: '?' } },
    incidents: [], voice: { turns: 0, windowMin: policy.windowMin, perHourMax: null, judgeTurns: null, judgeBudgetPerHour: null, failures: 0, tokens: null, latency: null },
    logs: null, blocker: { code: 'ok', line: '' }, stallSuspect: null, unreadable: [],
  });
  const ports: Partial<CyclePorts> = {
    async dump() {
      return { at: start.toISOString(), dir: null, sinceMin: policy.windowMin, hosts: [], hostErrors: [],
        loops: [dump()], seats: [], read: { bytes: 0, full: 0, incremental: 0, ms: 0 } };
    },
    liaison: () => ({ owner: policy.escalateTo, slaMin: null }),
    fleet: () => ({ landsPerH: 1, target: 1 }),
    overduePromises: () => 0,
    consumed: () => null,
    retiredHosts: () => new Set(),
    post(key, _to, body) { if (key.startsWith('homeostasis:card:')) cards.push(body); return cards.length + 1; },
    async drill() { return { md: '', dump: dump() }; },
  };
  const cycle = (minutes: number) => {
    const now = new Date(start.getTime() + minutes * 60_000);
    return runHomeostasisCycle({
      stateRoot: root, now, policy,
      ports: { ...ports, infra: () => ({ ok: true, at: now.toISOString(), rows: [] }) },
    });
  };
  const fail = (diff: string) => ({ ok: false as const, reason: 'FED-AUDITOR signal alarm', diff });
  const first = await cycle(0);
  const boundary = await cycle(grace);
  if (first.diagnosis.newFindings.length || boundary.diagnosis.newFindings.length || cards.length) {
    return fail('Newly missing signals should stay within the grace period');
  }
  const overdue = await cycle(grace + 1);
  const actual = overdue.diagnosis.newFindings.map(f => [f.key, f.state]);
  if (JSON.stringify(actual) !== JSON.stringify([['fixture:alive', 'warn'], ['fixture:honest_kpi', 'warn']]) ||
    overdue.mail.cards !== 1 || !cards[0]?.includes('미측정')) {
    return fail(`Expected owner alarm for both missing signals, got ${JSON.stringify(actual)} and ${overdue.mail.cards} cards`);
  }
  const repeat = await cycle(grace + 2);
  if (repeat.diagnosis.newFindings.length || repeat.mail.cards) return fail('Repeated missing readings reopened the alarm');
  missing = false;
  const recovered = await cycle(grace + 3);
  if (recovered.diagnosis.health[0]?.grade !== 'healthy' ||
    JSON.stringify(recovered.diagnosis.cleared) !== JSON.stringify(['fixture:alive', 'fixture:honest_kpi'])) {
    return fail('A measured healthy reading should clear the alarm');
  }
  return { ok: true as const };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIGNAL-UNKNOWN-IS-ALARM',
  title: 'FED-AUDITOR cards prolonged missing coordinator signals',
  run: ctx => runSignalUnknownScene(ctx.universeRoot, new Date(Date.UTC(2026, 11, 11) + ctx.seed * 60_000)),
}];
