import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { appendKnob, knobChange, knobPath, loadElanLedgerPolicy } from '../../../kit/elan-ledger/index.js';
import { claimLaunch, finishLaunch, launchKeyOf, listLaunches, parseRunTimeoutPolicy, recentGroupStarts, type RunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import { listFires } from '../../../loops/trigger-ledger-read.js';
import { openTriggerRegistry, registerTrigger, retireTrigger, tickTriggers, type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import { readTriggerDecl } from '../../../loops/trigger-declaration.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

const scene = 'TRIGGER-GROUPS-OWNER-BUDGET';
const repo = resolve(import.meta.dir, '../../../..');
const minute = 60_000; // unit conversion for the simulated clock
const crowd = 40; // the CEO scene: group A = 40 due triggers in one minute
const GROUP_A = 'SIM-GROUP-A';
const GROUP_B = 'SIM-GROUP-B';
const loneB = 'sim-b-0';

function shippedPolicy(groups: boolean): RunTimeoutPolicy {
  const policy = parseRunTimeoutPolicy(readFileSync(join(repo, 'graphs/policies/trigger-registry.yaml'), 'utf8'));
  if (groups) return policy;
  const { groups: _off, ...rate } = policy.startRate!;
  return { ...policy, startRate: rate };
}

interface MinuteOptions {
  owner?: string;
  knob?: number;
  prior?: number;
  concurrent?: boolean;
  processes?: boolean;
}

function setup(ctx: SimWorldScenarioContext, name: string, policy: RunTimeoutPolicy, opts: MinuteOptions = {}) {
  const { knob } = opts;
  const root = join(ctx.universeRoot, name);
  const stateRoot = join(root, 'state');
  mkdirSync(join(root, 'graphs/triggers'), { recursive: true });
  const t0 = Date.parse('2026-12-19T04:00:00Z') + (ctx.seed - 1) * 10 * minute;  // not-policy: the 12-19 13:00 KST minute · seeds 10 min apart
  let clock = t0;
  if (knob !== undefined) {
    const ledgerPolicy = loadElanLedgerPolicy();
    appendKnob(knobPath(stateRoot, 'GUARDIAN', ledgerPolicy), [knobChange({
      elan: 'GUARDIAN', knob: `trigger.group_budget.${GROUP_A}`, from: policy.startRate!.groups!.defaultBudget, to: knob, clamp: [-10, 10],
      reason: 'sim-group-budget', verify_at: new Date(t0 + minute).toISOString(), revert_if: 'waiting > 0',
    }, [], new Date(t0 - minute), ledgerPolicy.knob.freezeTtlMin)]);
  }
  const db = openTriggerRegistry(stateRoot);
  let pid = 4000; // not-policy: fake pid seed
  const deps: TriggerTickDeps = {
    now: () => new Date(clock), vars: { stateRoot, seatState: stateRoot },
    runGraph: async () => { throw new Error('expected detached launch'); },
    postCard: async () => 'card', scheduleAction: async () => {},
    launcher: {
      root, timeouts: policy, alive: () => true, stop: () => 'stopped',
      load: () => ({ load1: 0, ncpu: 18 }),
      start: async () => ({ pid: pid++, pidStartedAt: new Date(clock).toISOString() }),
    },
  };
  const register = (graphId: string, owner: string, group?: string, update = false) => {
    const file = `graphs/triggers/${graphId}.yaml`;
    writeFileSync(join(root, file), `graph_id: ${graphId}\n`);
    registerTrigger(db, { graphId, file, owner, group, cron: '* * * * *', timeZone: 'UTC',
      goal: { kind: 'file-mtime', path: `{stateRoot}/goals/${graphId}.json` }, goalDeadlineMin: policy.defaultSec / 60,
      maxAttempts: 1, backoffSec: [policy.deferSec], cutoverAfter: 0, staleAfterMin: policy.defaultSec / 60 }, { now: new Date(t0 - 3 * minute), packageRoot: root, update });
  };
  const aIds = Array.from({ length: crowd }, (_, i) => `sim-a-${String(i).padStart(2, '0')}`);
  // Reproduce the pre-cap registry. New admissions cannot create this overload.
  for (const id of aIds) register(id, opts.owner ?? GROUP_A, id);
  db.exec("UPDATE graph_trigger_registry SET decl_json=json_remove(decl_json,'$.group')");
  return { db, deps, aIds, register, t0, root, stateRoot, setClock: (ms: number) => { clock = ms; } };
}

// An upgrade sees old launch rows without their original group. The tick must still
// enforce the old group's budget after declarations change or a clock jumps ahead.
async function upgradeTick(ctx: SimWorldScenarioContext, future: boolean) {
  const policy = shippedPolicy(true);
  const { db, deps, aIds, register, t0, root } = setup(ctx, future ? 'upgrade-future' : 'upgrade-moved', policy);
  const budget = policy.startRate!.groups!.perGroup[GROUP_A] ?? policy.startRate!.groups!.defaultBudget;
  const addOld = (id: string, time: number) => {
    const at = new Date(time).toISOString();
    const runId = launchKeyOf(id, at, 1);
    claimLaunch(db, { runId, graphId: id, window: at, attempt: 1, launchKey: runId,
      graphPath: join(root, 'graphs/triggers', `${id}.yaml`), startedAt: at, timeoutSec: policy.defaultSec, inputJson: '{}' });
    finishLaunch(db, runId, 'done', at);
  };
  try {
    for (const id of aIds.slice(0, budget)) {
      addOld(id, t0 - 10_000);
      if (!future) register(id, GROUP_A, GROUP_B, true);
    }
    if (future) addOld(aIds[budget]!, t0 + 2 * 24 * 60 * minute);
    const candidate = aIds[budget + 1]!;
    const result = await tickTriggers(db, deps, { only: candidate });
    const starts = listLaunches(db).filter(row => row.graphId === candidate);
    return { starts: starts.length, events: result.map(e => [e.event, e.detail]) };
  } finally { db.close(); }
}

export async function periodic(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  for (const future of [false, true]) {
    const observed = await upgradeTick(ctx, future);
    ctx.recorder.event(future ? 'upgrade.future' : 'upgrade.moved', observed);
    if (observed.starts !== 0 || !observed.events.some(([event, detail]) => event === 'deferred' && String(detail).includes('group_budget.'))) {
      return simWorldFailure(JSON.stringify({ future, ...observed }));
    }
  }
  const policy = shippedPolicy(true);
  for (const owner of ['GUARDIAN', 'OP']) {
    const { db, deps, aIds, register } = setup(ctx, owner, policy, { owner });

    try {
      const ids = ['fed-observe', 'rail'];
      for (const id of ids) {
        const decl = readTriggerDecl(`graphs/ops/${id}.yaml`, repo);
        register(id, decl.owner, decl.group);
      }
      for (const id of aIds) await tickTriggers(db, deps, { only: id });
      const events = await tickTriggers(db, deps);
      const starts = listLaunches(db).map(r => r.graphId);
      const top = events.find(e => e.event === 'launch-cap')?.detail;
      const groups = policy.startRate!.groups!;
      const budget = groups.perGroup[owner] ?? groups.defaultBudget;
      const ok = ids.every(id => starts.includes(id) && top?.includes(id)) && starts.length === budget + ids.length;
      ctx.recorder.event('periodic.starts', { starts, top });
      if (!ok) return simWorldFailure(JSON.stringify({ starts, top, budget }));
    } finally { db.close(); }
  }
  return { ok: true };
}

async function minuteOf(ctx: SimWorldScenarioContext, name: string, policy: RunTimeoutPolicy, opts: MinuteOptions = {}) {
  const { db, deps, aIds, register, t0, root, stateRoot, setClock } = setup(ctx, name, policy, opts);
  let clock = t0;
  register(loneB, GROUP_B);
  const before = new Date(t0 - 2 * minute).toISOString();
  const prior = launchKeyOf(loneB, before, 1);
  claimLaunch(db, { runId: prior, graphId: loneB, window: before, attempt: 1, launchKey: prior, graphPath: join(root, 'graphs/triggers', `${loneB}.yaml`),
    startedAt: before, timeoutSec: policy.defaultSec, inputJson: '{}' });
  finishLaunch(db, prior, 'done', before);
  const old = new Date(t0 - 10_000).toISOString(); // not-policy: ten seconds inside the 60-s window
  for (const id of aIds.slice(0, opts.prior ?? 0)) {
    const runId = launchKeyOf(id, old, 1);
    claimLaunch(db, { runId, graphId: id, window: old, attempt: 1, launchKey: runId, graphPath: join(root, 'graphs/triggers', `${id}.yaml`),
      startedAt: old, timeoutSec: policy.defaultSec, inputJson: '{}' });
  }
  const db2 = opts.concurrent ? openTriggerRegistry(stateRoot) : null;
  try {
    let first: Awaited<ReturnType<typeof tickTriggers>>;
    if (opts.processes) {
      const child = join(import.meta.dir, 'trigger-groups-owner-budget-child.ts');
      const barrier = Date.now() + 2_000; // not-policy: boot time for both children before the shared instant
      const procs = [0, 1].map(() => Bun.spawn([process.execPath, child, stateRoot, root, String(clock), String(barrier)], { stdout: 'pipe', stderr: 'pipe' }));
      const outs = await Promise.all(procs.map(async p => { const out = await new Response(p.stdout).text(); await p.exited; return { code: p.exitCode, out }; }));
      if (outs.some(o => o.code !== 0)) throw new Error(`child tick failed: ${JSON.stringify(outs)}`);
      first = outs.flatMap(o => (JSON.parse(o.out.trim().split('\n').pop()!) as string[]).map(graphId => ({ graphId, event: 'launched' as const, detail: 'child' })));
    } else {
      first = db2
        ? (await Promise.all([tickTriggers(db, deps), tickTriggers(db2, deps)])).flat()
        : await tickTriggers(db, deps);
    }
    for (const e of first) if (e.event === 'launched' && e.graphId.startsWith('sim-a-')) retireTrigger(db, e.graphId, new Date(clock));
    clock += 5_000; // same minute, five seconds on
    setClock(clock);
    const second = await tickTriggers(db, deps);
    const at = new Date(t0).toISOString();
    const windowStart = new Date(t0 - policy.startRate!.windowSec * 1000).toISOString();
    const inWindow = listLaunches(db).filter(r => r.startedAt > windowStart);
    const aInWindow = inWindow.filter(r => r.graphId.startsWith('sim-a-')).length;
    const seeded = recentGroupStarts(db, clock, policy.startRate!.windowSec, GROUP_A);
    const launched = listLaunches(db).filter(r => r.startedAt >= at);
    const aStarts = launched.filter(r => r.graphId.startsWith('sim-a-')).length;
    const bStarted = first.some(e => e.event === 'launched' && e.graphId === loneB);
    const bFire = listFires(db, loneB, 5).find(f => f.window === at);
    const groupDefers = first.filter(e => e.event === 'deferred' && String(e.detail).includes(`group_budget.${GROUP_A}=`)).length;
    const keys = new Set(launched.map(r => r.launchKey));
    let bNext: boolean | null = null;
    if (opts.prior) {
      clock = t0 + policy.startRate!.windowSec * 1000 + 1_000; // not-policy: one second into the next window
      setClock(clock);
      bNext = (await tickTriggers(db, deps)).some(e => e.event === 'launched' && e.graphId === loneB);
    }
    return { aStarts, bStarted, bStatus: bFire?.status ?? null, bError: bFire?.error ?? null, groupDefers, total: launched.length,
      secondLaunched: second.filter(e => e.event === 'launched').length, duplicateKeys: launched.length - keys.size,
      aInWindow, seeded, windowTotal: inWindow.length, bNext };
  } finally { db2?.close(); db.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: scene, title: 'One group crowding the minute stops at its budget; the lone trigger of another group starts at once under the global cap', async run(ctx) {
    const policy = shippedPolicy(true);
    const rate = policy.startRate!;
    const g = rate.groups!;
    const ordinaryShare = rate.max - (rate.supervisorMax ?? 0);
    const budgetA = g.perGroup[GROUP_A] ?? g.defaultBudget;
    const knobTo = Math.min(g.range[1], budgetA + 1);
    const on = await minuteOf(ctx, 'on', policy);
    const knobbed = await minuteOf(ctx, 'knob', policy, { knob: knobTo });
    const switched = await minuteOf(ctx, 'switch', policy, { prior: budgetA });
    const raced = await minuteOf(ctx, 'race', policy, { concurrent: true });
    const procs = await minuteOf(ctx, 'procs', policy, { processes: true });
    const off = await minuteOf(ctx, 'off', shippedPolicy(false));
    const measured = { on, knobbed, off, switched, raced, procs, budgetA, knobTo, ordinaryShare, max: rate.max };
    ctx.recorder.event('trigger.groups-owner-budget', measured);
    const c1 = on.bStarted && on.aStarts === budgetA && on.groupDefers > 0 && on.total <= ordinaryShare && on.total <= rate.max;
    const c2 = knobbed.bStarted && knobbed.aStarts === knobTo && knobbed.total <= rate.max;
    const c3 = on.secondLaunched === 0 && on.duplicateKeys === 0;
    const r1 = !off.bStarted && off.aStarts === ordinaryShare && off.bStatus === 'retry-wait' && String(off.bError).includes('start_rate');
    const c4 = switched.seeded >= switched.aInWindow && switched.aStarts === 0 && switched.aInWindow === budgetA
      && switched.windowTotal <= rate.max && switched.bNext === true;
    const c5 = raced.aInWindow <= budgetA && raced.seeded === raced.aInWindow && raced.duplicateKeys === 0 && raced.windowTotal <= rate.max;
    const c6 = procs.aInWindow === budgetA && procs.seeded === procs.aInWindow && procs.duplicateKeys === 0 && procs.windowTotal <= rate.max
      && procs.total - procs.aInWindow === 1;
    const ok = c1 && c2 && c3 && c4 && c5 && c6 && r1;
    return ok ? { ok: true } : simWorldFailure(JSON.stringify({ c1, c2, c3, c4, c5, c6, r1, ...measured }));
  } },
];
