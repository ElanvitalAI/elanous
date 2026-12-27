import { join, resolve } from 'node:path';
import { tickDeps } from '../../../loops/trigger-cli.js';
import { claimLaunch, listLaunches, loadRunTimeoutPolicy, recordForcedStart, type RunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import { openTriggerRegistry, registerTrigger, tickTriggers, type TriggerDecl } from '../../../loops/trigger-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LOAD-BRAKE-STARTS-THE-LONGEST-WAITING-FIRST',
  title: 'The brake counts shared starts and the longest waiting trigger goes first',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const shipped = loadRunTimeoutPolicy();
    const rate = shipped.startRate!, shed = rate.shed!, own = shed.own!, aging = rate.aging!;
    let now = new Date('2026-12-26T00:00:00Z'); // reason: fixed scene clock
    const graphPath = join(repo, 'graphs/triggers/dsp-agent.yaml');
    const minute = rate.windowSec * 1000; // reason: scene clock uses the policy window
    const first = 'dsp-agent', supervisor = 'sim-supervisor';
    const makeDecl = (graphId: string): TriggerDecl => ({ graphId, file: 'graphs/triggers/dsp-agent.yaml', owner: 'SIM', cron: '0 * * * *', timeZone: 'UTC',
      goal: { kind: 'file-mtime', path: `{stateRoot}/goals/${graphId}.json` }, goalDeadlineMin: 60, maxAttempts: 3, backoffSec: [30], cutoverAfter: 0, staleAfterMin: 120 });
    const open = (name: string, hot: boolean, ids: readonly string[], chosen: RunTimeoutPolicy) => {
      const stateRoot = join(ctx.universeRoot, name), db = openTriggerRegistry(stateRoot);
      let pid = 1000; // reason: fake process identifiers
      const deps = tickDeps({ now: () => now, postCard: async () => 'card', hqGate: null, isolate: null, outcomes: {}, cutoverAfterOverride: () => 0,
        launcher: { root: repo, timeouts: chosen, alive: () => true, stop: () => 'stopped', load: () => ({ load1: hot ? shed.load1PerCore + 1 : 0, ncpu: 1 }),
          start: async () => ({ pid: ++pid, pidStartedAt: now.toISOString() }) } }, repo, stateRoot);
      deps.vars.seatState = stateRoot;
      deps.tickLimit = undefined; deps.tickShort = undefined; deps.tickStages = undefined; deps.tickThink = undefined;
      deps.watchFacts = undefined; deps.saturation = undefined; deps.council = undefined;
      for (const id of ids) registerTrigger(db, makeDecl(id), { now: new Date(now.getTime() - minute) });
      return { db, deps };
    };
    const base: RunTimeoutPolicy = { ...shipped, hqMax: shipped.hqMax * 10, reserve: undefined,
      startRate: { ...rate, supervisorMax: undefined, partition: false, groups: undefined, capacityReserve: undefined } };
    const seed = (db: ReturnType<typeof openTriggerRegistry>, id: string, way: 'gate' | 'short' | 'slot', i: number) => {
      const runId = `${way}-${i}`;
      claimLaunch(db, { runId, graphId: id, window: runId, attempt: 1, launchKey: runId, graphPath, startedAt: now.toISOString(), timeoutSec: shipped.defaultSec, inputJson: '{}', way });
    };
    try {
      const exempt = open('independent', true, [own.graphs[0]!], base);
      try {
        for (let i = 0; i < shed.max + own.max; i++) seed(exempt.db, `independent-${i}`, i % 2 ? 'short' : 'slot', i);
        const events = await tickTriggers(exempt.db, exempt.deps);
        if (!events.some(e => e.event === 'launched' && e.graphId === own.graphs[0])) throw new Error('Independent starts filled the gate');
        if (!events.some(e => e.event === 'launch-cap' && e.detail?.includes('short=') && e.detail.includes('slot='))) throw new Error('The pass omitted the independent ways');
      } finally { exempt.db.close(); }
      const places = open('own', true, [...own.graphs, 'sim-other'], base);
      try {
        for (let i = 0; i < shed.max; i++) seed(places.db, `gate-${i}`, 'gate', i);
        const events = await tickTriggers(places.db, places.deps);
        const rows = listLaunches(places.db);
        if (rows.filter(r => r.way === 'own').length !== own.max || own.graphs.some(id => !rows.some(r => r.graphId === id && r.way === 'own')))
          throw new Error('The own places did not admit the declared graphs');
        if (events.some(e => e.event === 'launched' && !own.graphs.includes(e.graphId))) throw new Error('The full shared gate admitted another graph');
      } finally { places.db.close(); }
      const forcePolicy: RunTimeoutPolicy = { ...base, reserve: { slots: shipped.hqMax, graphs: [supervisor], lagMin: 600, shedMax: 1, cardTo: 'SIM' },
        startRate: { ...base.startRate!, shed: { ...shed, first: [first], own: undefined } } };
      const force = open('forced', true, [first, supervisor], forcePolicy);
      try {
        for (let i = 0; i < shed.max; i++) seed(force.db, `gate-${i}`, 'gate', i);
        for (const [id, offset] of [[supervisor, aging.starvedAfter * 2], [first, aging.starvedAfter]] as const) {
          for (let i = 0; i < aging.starvedAfter; i++) {
            const window = new Date(now.getTime() - (offset + i + 1) * minute).toISOString();
            force.db.query("INSERT INTO graph_trigger_fires (graph_id, window, stage, status, attempt, error, updated_at) VALUES (?, ?, 'live', 'stale-skipped', 0, 'coalesced: cap-deferred', ?)").run(id, window, window);
          }
        }
        for (let i = 1; i < aging.forceMax; i++) recordForcedStart(force.db, `prior-${i}`, `prior-${i}`, now.toISOString());
        const started = (await tickTriggers(force.db, force.deps)).filter(e => e.event === 'launched').map(e => e.graphId);
        if (started.join() !== supervisor) throw new Error(`Oldest forced start: ${started.join()}`);
        if (listLaunches(force.db).filter(r => r.way === 'forced').length !== 1) throw new Error('Forced allowance was exceeded');
        now = new Date(now.getTime() + minute);
        for (let i = 0; i < shed.max; i++) seed(force.db, `next-gate-${i}`, 'gate', shed.max + i);
        const next = (await tickTriggers(force.db, force.deps)).filter(e => e.event === 'launched').map(e => e.graphId);
        if (!next.includes(first)) throw new Error(`The deferred DSP did not start in the next window: ${next.join()}`);
      } finally { force.db.close(); }
      const calm = async (name: string, withOwn: boolean) => {
        const w = open(name, false, [first, supervisor], { ...base, startRate: { ...base.startRate!, shed: { ...shed, own: withOwn ? own : undefined } } });
        try { return (await tickTriggers(w.db, w.deps)).filter(e => e.event === 'launched').map(e => e.graphId); }
        finally { w.db.close(); }
      };
      if (JSON.stringify(await calm('calm-old', false)) !== JSON.stringify(await calm('calm-new', true))) throw new Error('Calm order changed');
      ctx.recorder.event('load-brake', { shared: shed.max, own: own.max, forced: aging.forceMax });
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
  },
}];
