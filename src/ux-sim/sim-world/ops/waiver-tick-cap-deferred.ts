import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendKnob, knobChange, knobPath, loadElanLedgerPolicy } from '../../../kit/elan-ledger/index.js';
import { listLaunches, loadRunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import { openTriggerRegistry, registerTrigger, requestFire, tickTriggers, type TriggerDecl, type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const WAIVER = 'review-waiver';
const LAND_STAGE = 'land-stage-organ';
const POLICY = loadRunTimeoutPolicy();
const RATE = POLICY.startRate!;
const RESERVE = POLICY.reserve!;
const CAPACITY = RATE.capacityReserve![0]!;
const ORDINARY = Array.from({ length: POLICY.hqMax - RESERVE.slots }, (_, i) => `ordinary-${i}`);
const SUPERVISORS = RESERVE.graphs.filter(id => id !== CAPACITY).slice(0, RESERVE.slots);
const SENSOR = 'sim-sensor';
const WINDOW_MS = RATE.windowSec * 1000; // not-policy: seconds to milliseconds

function rig(ctx: SimWorldScenarioContext, name: string, slots?: number, hot = false) {
  const root = join(ctx.universeRoot, name);
  const dir = join(root, 'graphs', 'triggers');
  const stateRoot = join(root, 'state');
  mkdirSync(dir, { recursive: true });
  let time = Date.parse('2026-12-14T00:00:00Z');
  const now = () => new Date(time);
  if (slots !== undefined) {
    const ledgerPolicy = loadElanLedgerPolicy();
    const file = knobPath(stateRoot, 'GUARDIAN', ledgerPolicy);
    // A legacy/wider writer range deliberately exercises the consumer's narrower YAML clamp.
    appendKnob(file, [knobChange({
      elan: 'GUARDIAN', knob: 'trigger.landing_critical_slots', from: 1, to: slots, clamp: [-10, 10],
      reason: 'sim-waiver-cap', verify_at: new Date(time + WINDOW_MS).toISOString(), revert_if: 'waiting > 0',
    }, [], now(), ledgerPolicy.knob.freezeTtlMin)]);
  }
  const db = openTriggerRegistry(stateRoot);
  let pid = 0;
  const stopped: number[] = [];
  const deps: TriggerTickDeps = {
    now, vars: { stateRoot, seatState: root },
    runGraph: async () => { throw new Error('unexpected inline run'); },
    postCard: async () => 'sim-card',
    scheduleAction: async () => {},
    launcher: {
      root, timeouts: POLICY,
      start: async () => ({ pid: ++pid, pidStartedAt: now().toISOString() }),
      alive: () => true,
      stop: p => { stopped.push(p); return 'sim-stop'; },
      load: () => ({ load1: hot ? RATE.shed!.load1PerCore + 1 : 0, ncpu: 1 }),
    },
  };
  const register = (graphId: string, options: Partial<Pick<TriggerDecl, 'cron' | 'lane'>> = {}) => {
    const file = `graphs/triggers/${graphId}.yaml`;
    writeFileSync(join(root, file), `graph_id: ${graphId}\n`);
    registerTrigger(db, {
      graphId, file, owner: 'SIM-OWNER', cron: '* * * * *', timeZone: 'UTC',
      goal: { kind: 'file-mtime', path: `{stateRoot}/goals/${graphId}` },
      goalDeadlineMin: POLICY.defaultSec / 60, maxAttempts: 1, backoffSec: [POLICY.deferSec],
      cutoverAfter: 0, staleAfterMin: POLICY.defaultSec / 60, ...options,
    }, { now: new Date(time - WINDOW_MS) });
  };
  const tick = async (id: string) => {
    const events = await tickTriggers(db, deps, { only: id });
    const result = {
      started: events.filter(event => event.event === 'launched').length,
      deferred: events.find(event => event.event === 'deferred')?.detail ?? '',
    };
    ctx.recorder.event('trigger-tick', { name, id, ...result });
    return result;
  };
  const advance = () => { time += WINDOW_MS; };
  const fill = async (ids: readonly string[]) => {
    let started = 0;
    for (const id of ids) {
      register(id);
      started += (await tick(id)).started;
      advance();
    }
    return started;
  };
  return { db, now, register, tick, fill, advance, stopped, open: () => listLaunches(db).filter(l => l.status === 'running').length };
}

function check(ctx: SimWorldScenarioContext, observed: Record<string, unknown>, expected: Record<string, unknown>): SimWorldScenarioOutcome {
  ctx.recorder.event('simkit.metric', observed);
  return JSON.stringify(observed) === JSON.stringify(expected)
    ? { ok: true }
    : { ok: false, diff: `expected ${JSON.stringify(expected)}, got ${JSON.stringify(observed)}` };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WAIVER-TICK-CAP-DEFERRED',
    title: 'Waiver starts after the ordinary share fills and the full think pool stays bounded',
    async run(ctx) {
      const w = rig(ctx, 'default');
      try {
        const ordinary = await w.fill(ORDINARY);
        const supervisors = await w.fill(SUPERVISORS);
        w.register(WAIVER);
        const waiver = (await w.tick(WAIVER)).started;
        w.advance();
        w.register(LAND_STAGE);
        const next = await w.tick(LAND_STAGE);
        return check(ctx, { defaultSlots: POLICY.reserve?.landingCritical?.slots, ordinary, supervisors, waiver, next: next.started, full: next.deferred.includes(`hq_max=${POLICY.hqMax}`), open: w.open() },
          { defaultSlots: 1, ordinary: ORDINARY.length - 1, supervisors: RESERVE.slots, waiver: 1, next: 0, full: true, open: POLICY.hqMax });
      } finally { w.db.close(); }
    },
  },
  {
    id: 'WAIVER-TICK-CAP-DEFERRED-EDGES',
    title: 'Ledger range, start limits, capacity launches and the reflex share',
    async run(ctx) {
      for (const [name, knob, ordinary, waiver, landingStage] of [
        ['off', 0, 8, 0, 0], ['two', 2, 6, 1, 1], ['low', -10, 8, 0, 0], ['high', 10, 4, 1, 1],
      ] as const) {
        const w = rig(ctx, name, knob);
        try {
          const count = await w.fill(ORDINARY);
          w.register(WAIVER);
          w.register(LAND_STAGE);
          const first = await w.tick(WAIVER);
          const second = await w.tick(LAND_STAGE);
          const result = check(ctx, { ordinary: count, waiver: first.started, stage: second.started, stopped: w.stopped.length },
            { ordinary, waiver, stage: landingStage, stopped: 0 });
          if (!result.ok) return result;
        } finally { w.db.close(); }
      }
      for (const hot of [false, true]) {
        const w = rig(ctx, hot ? 'shed' : 'normal-rate', undefined, hot);
        try {
          const max = hot ? RATE.shed!.max : RATE.max;
          const ordinaryRate = max - Math.min(RATE.supervisorMax!, max - 1);
          for (const id of ORDINARY.slice(0, ordinaryRate)) { w.register(id); await w.tick(id); }
          w.register(WAIVER);
          const blocked = await w.tick(WAIVER);
          w.register(CAPACITY);
          const capacity = await w.tick(CAPACITY);
          w.register(SENSOR, { lane: 'reflex' });
          const reflex = await w.tick(SENSOR);
          const result = check(ctx, { rate: blocked.deferred.includes('start_rate.'), shedding: blocked.deferred.includes('shed:'), capacity: capacity.started, reflex: reflex.started },
            { rate: true, shedding: hot, capacity: 1, reflex: 1 });
          if (!result.ok) return result;
        } finally { w.db.close(); }
      }
      return { ok: true };
    },
  },
  {
    id: 'WAIVER-TICK-CAP-DEFERRED-EVENT',
    title: 'A synthetic waiver window is claimed by the real trigger tick in the saturated minute',
    async run(ctx) {
      const w = rig(ctx, 'event');
      try {
        const ordinary = await w.fill(ORDINARY);
        w.register(WAIVER, { cron: '0 12 * * *' });
        const queued = requestFire(w.db, WAIVER, w.now(), 'simulated waiver window');
        const first = await w.tick(WAIVER);
        const again = await w.tick(WAIVER);
        return check(ctx, { ordinary, queued: queued !== null, started: first.started, duplicate: again.started, open: w.open() },
          { ordinary: 7, queued: true, started: 1, duplicate: 0, open: 8 });
      } finally { w.db.close(); }
    },
  },
];
