// SHED-KEEPS-ITS-ORDER — 12-23 10:00–12:20 HQ stood at load 109 on 18 cores. The brake cut the starts from 16 to 6 a minute, three of them for
// the desk and the trains, two for some 30 supervisors: the conductor that places the fleet's work finished 3 of 22 windows.
// Fake outside = the clock, the load and the processes. Real code = tickTriggers and the pack reader.
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseRunTimeoutPolicy, type RunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import { openTriggerRegistry, registerTrigger, tickTriggers, type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const minute = 60_000, t0 = Date.parse('2026-12-23T01:00:00Z'), ticks = 6;
const fleet = 'zz-fleet', watch = 'zz-watch', others = Array.from({ length: 8 }, (_, i) => `a-sup-${i}`), reports = ['a-report-1', 'a-report-2', 'a-report-3'];
const ids = [...others, ...reports, fleet, watch];

async function replay(root: string, o: { load1: number; first?: string[]; /** its start fails in the first pass, and the second pass is its retry */ fails?: string; /** its start never answers */ hangs?: string; /** rows one after another, as at HQ */ serial?: boolean; /** it comes 10 s after a pass that used every start, and its policy may force one */ late?: string }) {
  const graphs = join(root, 'graphs', 'triggers'), stateRoot = join(root, 'state'), goals = join(stateRoot, 'goals');
  mkdirSync(graphs, { recursive: true }); mkdirSync(goals, { recursive: true });
  for (const id of ids) writeFileSync(join(graphs, `${id}.yaml`), `graph_id: ${id}\n`);
  const timeouts: RunTimeoutPolicy = { defaultSec: 3600, perGraph: {}, lagWarnSec: 120, deferSec: 30, hqMax: 100,
    reserve: { slots: 20, graphs: [...others, fleet], lagMin: 600, shedMax: 2, cardTo: 'SIM-GUARDIAN', mode: 'partition' },
    startRate: { windowSec: 60, max: 16, supervisorMax: 10, partition: true, ...(o.late ? { capacityReserve: [o.late], aging: { cadenceFactor: 3, waitMaxMin: 10, conditionCadenceMin: 30, starvedAfter: 3, forceMax: 2 } } : {}), shed: { load1PerCore: 3, max: 6, ...(o.first ? { first: o.first } : {}) } } };
  const db = openTriggerRegistry(stateRoot), alive = new Set<number>(), launched = new Map<string, number>(), caps: string[] = [];
  let clock = t0, pid = 7000, order: string[] = [];
  const firstOrder: string[][] = [];
  const deps: TriggerTickDeps = {
    now: () => new Date(clock), vars: { stateRoot, seatState: root }, runGraph: async () => { throw new Error('unexpected in-process run'); },
    postCard: async () => 'card', scheduleAction: async () => {},
    launcher: { root, timeouts, start: async i => {
        if (o.hangs && JSON.stringify(i).includes(o.hangs)) return new Promise(() => {});
        if (o.fails && clock === t0 && JSON.stringify(i).includes(o.fails)) throw new Error('no process');
        alive.add(++pid); return { pid, pidStartedAt: new Date(clock).toISOString() }; }, alive: p => alive.has(p),
      stop: p => { alive.delete(p); return `stopped pid ${p}`; }, ledgerStatus: () => 'done', load: () => ({ load1: o.load1, ncpu: 18 }) },
    ...(o.serial ? { isolate: { policy: { budgetMs: 60_000, quarantineAfter: 3, releaseAfter: 3, childTimeoutMs: 60_000 }, launch: async () => ({ pid: 1, pidStartedAt: '' }), alive: () => false, stop: () => '' } } : {}),
  };
  const register = (id: string) => registerTrigger(db, { graphId: id, file: `graphs/triggers/${id}.yaml`, owner: 'SIM-OWNER', cron: '*/2 * * * *', timeZone: 'UTC',
    goal: { kind: 'file-mtime', path: `{stateRoot}/goals/${id}.json` }, goalDeadlineMin: 60, maxAttempts: 3, backoffSec: [30], cutoverAfter: 0, staleAfterMin: 30 }, { now: new Date(t0 - minute) });
  ids.filter(id => id !== o.late).forEach(register);
  try {
    for (let i = 0; i < ticks; i++) {
      order = [];
      if (o.hangs) {   // the pass itself waits for the start that never answers: what the others did is read from the launch rows
        await Promise.race([tickTriggers(db, deps), new Promise(r => setTimeout(r, 6_000))]);   // the pass has no end here
        return { fleet: 0, watch: 0, total: (db.query('SELECT COUNT(DISTINCT graph_id) AS n FROM graph_trigger_launches WHERE pid IS NOT NULL').get() as { n: number }).n, order: firstOrder, caps };
      }
      for (const e of await tickTriggers(db, deps)) {
        if (e.event === 'launched') { launched.set(e.graphId, (launched.get(e.graphId) ?? 0) + 1); order.push(e.graphId); }
        if (e.event === 'launch-cap') caps.push(String(e.detail));
      }
      firstOrder.push(order);
      if (o.late && i === 0) { register(o.late); clock += 10_000; continue; }
      if (o.late && i === 1) return { fleet: 0, watch: 0, total: firstOrder.flat().length, order: firstOrder, caps };
      alive.clear(); clock += 2 * minute;
      for (const id of ids) { const f = join(goals, `${id}.json`); writeFileSync(f, '{}'); utimesSync(f, new Date(clock - minute), new Date(clock - minute)); }
    }
    return { fleet: launched.get(fleet) ?? 0, watch: launched.get(watch) ?? 0, total: [...launched.values()].reduce((a, b) => a + b, 0), order: firstOrder, caps };
  } finally { db.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SHED-KEEPS-ITS-ORDER',
  title: 'with the load brake on, the listed graphs start first and what waits behind them is counted',
  async run(ctx) {
    const fail = (why: string, x: unknown) => simWorldFailure(`${why} · ${JSON.stringify(x).slice(0, 600)}`);
    const first = [fleet, watch], old = await replay(join(ctx.universeRoot, 'old'), { load1: 109 }), now = await replay(join(ctx.universeRoot, 'now'), { load1: 109, first });
    // E1 · without the list the two wait their turn behind the others
    if (old.fleet === ticks && old.watch === ticks) return fail('the scene does not show the wait', old);
    // C1 · with it both start in every pass, before all others, and the brake lets no more start than before
    if (now.fleet !== ticks || now.watch !== ticks || now.order.some(o => !first.includes(o[0]!) || !first.includes(o[1]!))) return fail('a listed graph did not go first', now);
    if (now.total > 6 * ticks || now.total < old.total) return fail('the number of starts changed', { old: old.total, now: now.total });
    // C2 · every braked pass says how many waited
    if (now.caps.length !== ticks || now.caps.some(c => !/\) · [1-9][0-9]* behind/.test(c))) return fail('the pass does not say how many waited', now.caps);
    // C4 · a start that failed is tried again ahead of the others too, and no pass starts more than the brake allows
    const again = await replay(join(ctx.universeRoot, 'again'), { load1: 109, first, fails: fleet });
    if (again.order[0]!.includes(fleet) || again.order[1]![0] !== fleet && again.order[1]![1] !== fleet) return fail('the retry of a listed graph waits behind the others', again.order);
    if ([...now.order, ...again.order].some(o => o.length > 6)) return fail('a pass started more than the brake allows', [...now.order, ...again.order].filter(o => o.length > 6));
    // E3 · a listed graph whose start never answers holds nobody else
    for (const serial of [false, true]) {
      const hung = await replay(join(ctx.universeRoot, `hung-${serial}`), { load1: 109, first, hangs: fleet, serial });
      if (hung.total !== 5) return fail('one start that hangs held the other graphs', { serial, started: hung.total });
    }
    // E4 · it arrives after the brake's six starts, and its own policy may force a start: it waits, the minute stays at six
    const late = await replay(join(ctx.universeRoot, 'late'), { load1: 109, first, late: fleet });
    if (late.order[0]!.length !== 6 || late.order[1]!.length) return fail('a listed graph started on top of the brake', late.order);
    // E2 · without the brake the list changes nothing
    const calm = await replay(join(ctx.universeRoot, 'calm'), { load1: 10 }), listed = await replay(join(ctx.universeRoot, 'listed'), { load1: 10, first });
    if (JSON.stringify(calm.order) !== JSON.stringify(listed.order)) return fail('the list changes a pass without the brake', { calm: calm.order, listed: listed.order });
    // C3 · the shipped policy names the organs that keep work moving
    const shipped = parseRunTimeoutPolicy(readFileSync(resolve(import.meta.dir, '../../../../graphs/policies/trigger-registry.yaml'), 'utf8')).startRate?.shed?.first ?? [];
    const missing = ['fleet-conductor', 'heal-agent', 'director-catch-watch', 'tc-super-agent', 'guardian', 'dsp-agent'].filter(id => !shipped.includes(id));
    if (missing.length) return fail('the policy misses an organ', missing);
    ctx.recorder.event('shed-keeps-its-order:measured', { old: { fleet: old.fleet, watch: old.watch }, now: { fleet: now.fleet, watch: now.watch } });
    return { ok: true };
  },
}];
