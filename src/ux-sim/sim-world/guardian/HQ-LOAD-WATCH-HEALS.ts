// HQ-LOAD-WATCH-HEALS: 12-27, 60 to 90 on the 18 cores of HQ for hours. Five watches saw it and none took anything off.
// The real pass (runHqLoadReliefLive), the real trigger registry and the shipped policy, on a fake clock. Fakes: the load, the process table, mail.
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadHqReliefPolicy, readHqRelief, readHqReliefState, runHqLoadReliefLive, type HqReliefPolicy } from '../../../kit/host-load-relief/hq.js';
import { readReliefRows } from '../../../kit/host-load-relief/live.js';
import { tickDeps } from '../../../loops/trigger-cli.js';
import { finishLaunch, loadRunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import { openTriggerRegistry, registerTrigger, tickTriggers } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

const CORES = 18; // reason: the incident's machine
const MIN = 60_000; // reason: unit conversion
const LATE = 'els-update-all', HEAVY = 'repo-pack-maint', REPORT = 'op-bulletin', LANDING = 'land-graph', SUPERVISOR = 'cos-capacity';

export function hqWorld(root: string, load5: (heavyStarts: number, min: number) => number, policy: HqReliefPolicy = loadHqReliefPolicy()) {
  const T0 = Date.parse('2026-12-27T01:00:00Z'); let now = T0; // reason: a fixed scene clock
  const db = openTriggerRegistry(root), repo = resolve(import.meta.dir, '../../../..'), shipped = loadRunTimeoutPolicy();
  const starts: { id: string; min: number }[] = [], cards: string[] = [], faults: string[] = [];
  const min = () => (now - T0) / MIN;
  const goal = join(root, 'goal'); mkdirSync(root, { recursive: true }); writeFileSync(goal, 'x');
  const deps = tickDeps({ now: () => new Date(now), postCard: async card => { faults.push(JSON.stringify(card)); return 'card'; }, hqGate: null, isolate: null, outcomes: {}, cutoverAfterOverride: () => 0,
    launcher: { root: repo, timeouts: { ...shipped, startRate: undefined, reserve: { slots: 1, graphs: [SUPERVISOR], lagMin: 600, shedMax: 1, cardTo: 'SIM' } }, alive: () => true, stop: () => 'stopped',
      load: () => ({ load1: 0, ncpu: CORES }), start: async row => { starts.push({ id: row.graphId, min: min() }); return { pid: 1000 + starts.length, pidStartedAt: new Date(now).toISOString() }; } } }, repo, root);
  deps.vars.seatState = root;
  deps.tickLimit = undefined; deps.tickShort = undefined; deps.tickStages = undefined; deps.tickThink = undefined;
  deps.watchFacts = undefined; deps.saturation = undefined; deps.council = undefined;
  const register = (graphId: string) => registerTrigger(db, { graphId, file: 'graphs/triggers/dsp-agent.yaml', owner: 'SIM', cron: '*/5 * * * *', timeZone: 'UTC',
    goal: { kind: 'file-mtime', path: '{stateRoot}/goal' }, goalDeadlineMin: 60, maxAttempts: 1, backoffSec: [30], cutoverAfter: 0, staleAfterMin: 120 }, { now: new Date(now - MIN) });
  for (const id of [HEAVY, REPORT, LANDING, SUPERVISOR]) register(id);
  /** One guardian pulse and one trigger pass, five minutes after the last. */
  const step = async (guardian = true) => {
    if (guardian) runHqLoadReliefLive({ stateRoot: root, host: 'hq', nowMs: now, policy, post: (_, body) => cards.push(body), ports: {
      load: () => ({ load5: load5(starts.filter(s => s.id === HEAVY && min() - s.min <= 10).length, min()), ncpu: CORES }),
      table: () => { table += 1; return ` 40 1 0:0${table % 10}.00 /usr/bin/bun /repo/bin/elanous.mjs land train --token sim-word\n 41 1 0:01.00 /sbin/idle\n`; }, sleep: () => {},
      organ: { observe: () => ' 1 0 1 01:00 0.0 100 root /sbin/launchd\n', registry: () => [], kill: () => { throw new Error('nothing may be ended'); }, card: (_, body) => cards.push(body),
        record: row => { rows.push(row); } } } });
    await tickTriggers(db, deps);
    utimesSync(goal, new Date(now + 1000), new Date(now + 1000));
    for (const r of db.query("SELECT run_id AS id FROM graph_trigger_launches WHERE status = 'running'").all() as { id: string }[]) finishLaunch(db, r.id, 'done', new Date(now + 1000).toISOString());
    now += 5 * MIN; // reason: the trigger's own cadence
  };
  let table = 0; const rows: ReturnType<typeof readReliefRows> = [];
  const count = (id: string, from: number, to: number) => starts.filter(s => s.id === id && s.min >= from && s.min < to).length;
  return { db, register, step, min, count, starts, cards, faults, rows, origin: (later: number) => readHqRelief(root, now - 5 * MIN + later * MIN).origins[0]?.name ?? null, held: () => readHqReliefState(root).acts.map(a => a.step), run: async (until: number, guardian = true) => { while (min() < until) await step(guardian); } };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-LOAD-WATCH-HEALS',
  title: 'HQ over its load line: the watch takes housekeeping off, the load falls and everything comes back; what does not help is taken back',
  async run(ctx) {
    const diffs: string[] = [];
    const want = (name: string, got: unknown, expected: unknown) => { if (JSON.stringify(got) !== JSON.stringify(expected)) diffs.push(`${name}: ${JSON.stringify(got)} instead of ${JSON.stringify(expected)}`); };
    const real = (heavy: number) => 44 + 10 * heavy; // reason: 64 to 74 with the packing, 44 without it, both of the incident's night
    // 1. the load rises, the watch acts, the load falls, the triggers come back
    const w = hqWorld(join(ctx.universeRoot, 'heals'), real);
    try {
      await w.run(25);
      want('held after two pulses over the line', w.held(), ['rest']);
      await w.run(35);
      want('packing while held', w.count(HEAVY, 20, 30), 0);
      want('landing goes on', w.count(LANDING, 0, 35), 7);
      want('supervisor goes on', w.count(SUPERVISOR, 0, 35), 7);
      want('given back under the recovery line', [w.held(), w.rows.some(r => r.action === 'drain-release' && r.ok)], [[], true]);
      await w.run(40);
      if (!w.count(HEAVY, 30, 40)) diffs.push('the packing never came back');
      want('no trigger alarm', w.faults, []);
      ctx.recorder.event('hq-load.heals', { starts: w.starts.length, rows: w.rows.map(r => r.line) });
    } finally { w.db.close(); }
    // 2. the load comes from elsewhere: both steps are taken back, the card names the origin and no argument of it
    const o = hqWorld(join(ctx.universeRoot, 'elsewhere'), () => 80);
    try {
      await o.run(45);
      want('taken back', o.rows.filter(r => r.action === 'hq-undo').map(r => String(r.facts?.step)), ['rest', 'space']);
      want('nothing held in vain', o.held(), []);
      want('the largest origin, for the OP tick', [o.origin(0), o.origin(60)], ['elanous.mjs land train', null]);
      want('one card with the origin', [o.cards.length, /elanous\.mjs land train/u.test(o.cards[0] ?? ''), /sim-word/u.test(JSON.stringify([o.cards, o.rows]))], [1, true, false]);
      want('landing goes on elsewhere', o.count(LANDING, 0, 45), 9);
      if (!o.count(HEAVY, 25, 45)) diffs.push('the packing stayed held in vain');
    } finally { o.db.close(); }
    // 3. the guardian dies while it holds: the holds end by themselves
    const g = hqWorld(join(ctx.universeRoot, 'guardian-gone'), () => 80);
    try {
      await g.run(15); want('held before the guardian dies', g.held(), ['rest']);
      await g.run(50, false);
      if (!g.count(HEAVY, 40, 50)) diffs.push('a hold outlived the guardian');
    } finally { g.db.close(); }
    // 4. the step helped and the load stays between the two lines: the step stays, and a listed trigger that comes later joins it
    const l = hqWorld(join(ctx.universeRoot, 'late'), (_, min) => (min <= 10 ? 80 : 52)); // reason: 4.4 and 2.9 per core
    try {
      await l.run(15); l.register(LATE); await l.run(40);
      want('a later trigger starts once and is then held', [l.held(), l.count(LATE, 15, 40), l.count(HEAVY, 15, 40)], [['rest'], 1, 0]);
    } finally { l.db.close(); }
    // 5. red without the repair: the switch off, and the packing keeps HQ over its line
    const shipped = loadHqReliefPolicy();
    const off = hqWorld(join(ctx.universeRoot, 'off'), real, { ...shipped, relief: { ...shipped.relief, enabled: false } });
    try { await off.run(30); want('switch off: nothing held', [off.count(HEAVY, 0, 30), off.held()], [6, []]); } finally { off.db.close(); }
    return diffs.length ? { ok: false, diff: diffs.join(' | ') } : { ok: true };
  },
}];
