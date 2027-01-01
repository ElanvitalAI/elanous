import { strict as assert } from 'node:assert';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { finishLaunch, loadRunTimeoutPolicy, openLaunches } from '../../../loops/trigger-launch.js';
import { openTriggerRegistry, registerTrigger, tickTriggers, type TickEvent, type TriggerDecl, type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import { recordInProcessDurations, rowIsolatePolicy } from '../../../loops/trigger-row-isolate.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const MIN = 60_000; // one minute
const epoch = Date.parse('2027-01-01T11:14:01+09:00');
export const SEATS = 4; // not-policy: the played floor of ordinary places, as on 01-01

/** The real full pass and the real `--only` pass over one registry; only the processes are played. */
export function world(root: string, lanes: TriggerTickDeps['tickStages']) {
  mkdirSync(join(root, 'graphs'), { recursive: true });
  const db = openTriggerRegistry(root);
  let clock = epoch, pid = 100;
  const live = new Set<number>(), cards: string[] = [], wrappers: { id: string; pid: number }[] = [], runs = new Map<string, number>();
  const now = () => new Date(clock), said = { event: false };
  const iso = rowIsolatePolicy();
  const deps: TriggerTickDeps = {
    now, sleep: async ms => { clock += ms; }, vars: { stateRoot: root, seatState: root }, tickLimit: SEATS, tickStages: lanes,
    runGraph: async () => { throw new Error('unexpected in-process run'); },
    postCard: async (_to, body) => { if (body.startsWith('[graph-trigger no turn]')) cards.push(body); return 'sent'; }, scheduleAction: async () => {},
    probes: { now, readJson: () => ({ asked: said.event }) } as never,
    isolate: { policy: iso, alive: p => live.has(p), stop: () => 'gone',
      launch: async id => { live.add(++pid); wrappers.push({ id, pid }); return { pid, pidStartedAt: now().toISOString() }; } },
    launcher: { root, timeouts: loadRunTimeoutPolicy(), alive: p => live.has(p), stop: () => 'gone',
      async start(row) { live.add(++pid); runs.set(row.graphId, pid); return { pid, pidStartedAt: now().toISOString() }; } },
  };
  return {
    db, cards, runs, said, wrappers,
    add(graphId: string, extra: Partial<TriggerDecl> = { cron: '* * * * *', timeZone: 'UTC' }) {
      const file = 'graphs/' + graphId + '.yaml';
      writeFileSync(join(root, file), 'graph_id: ' + graphId + '\n');
      registerTrigger(db, { graphId, file, owner: 'SIM', group: graphId, goal: { kind: 'file-mtime', path: '{stateRoot}/' + graphId },
        goalDeadlineMin: 20, maxAttempts: 3, backoffSec: [60], cutoverAfter: 0, staleAfterMin: 30, ...extra } as TriggerDecl, { now: new Date(epoch - MIN), packageRoot: root });
    },
    setApart(graphId: string) {
      for (let i = 0; i < iso.quarantineAfter; i++) recordInProcessDurations(db, new Map([[graphId, iso.budgetMs + 1]]), iso, now().toISOString());
    },
    /** One full pass at the next even minute; then every process it started does its own pass and ends. */
    async pass(n: number) {
      clock = Math.max(clock, epoch + n * 2 * MIN);
      const from = wrappers.length, events = await tickTriggers(db, deps);
      for (const w of wrappers.slice(from)) {
        await tickTriggers(db, { ...deps, isolate: { ...deps.isolate!, selfPid: w.pid } }, { only: w.id });
        live.delete(w.pid);
      }
      return events;
    },
    only: (id: string) => tickTriggers(db, deps, { only: id }),
    children: () => openLaunches(db).filter(l => l.pid && live.has(l.pid)).length,
    /** The runs of these rows end well (all = every run). */
    end(pick: (id: string) => boolean) {
      for (const l of openLaunches(db)) if (pick(l.graphId)) {
        writeFileSync(join(root, l.graphId), l.runId); utimesSync(join(root, l.graphId), now(), now());
        finishLaunch(db, l.runId, 'done', now().toISOString()); if (l.pid) live.delete(l.pid);
      }
    },
  };
}

/** Why this row was put off in a pass. */
const refusals = (events: readonly TickEvent[], id: string) => events.filter(e => e.graphId === id && e.event === 'deferred').map(e => e.detail ?? '');

/** 01-01 11:15: an asked install waits, its row was just set apart, and more rows are due than one pass can start. */
export async function startsUsedUp(root: string) {
  const wide = { name: 'wide', max: 200, dedicated: true }; // not-policy: a played lane without a seat limit, so only the starts are short
  const busy = Array.from({ length: 90 }, (_, i) => 'busy-' + i); // not-policy: more than three passes of starts
  const w = world(root, new Map([...busy.map(id => [id, wide] as const), ['asked-install', { name: 'rail_decision', max: 1, dedicated: true }]]));
  try {
    for (const id of busy) w.add(id);
    w.add('asked-install', { condition: { predicate: { kind: 'json-field', path: 'asked', field: 'asked', equals: true }, cooldownMin: 1, onMaxWait: 'card' } });
    await w.pass(0); w.end(() => true);
    w.setApart('asked-install'); w.said.event = true;
    const why: string[] = [];
    for (let n = 1; n <= 2; n++) {
      const events = await w.pass(n); w.end(id => id !== 'asked-install');
      why.push(...refusals(events, 'asked-install'));
    }
    assert.match(why[0] ?? '', /pacing budget exhausted/u, 'the first pass had no start left');
    assert.ok(w.runs.has('asked-install'), 'two passes, and the asked install did not start: ' + why.join(' | '));
    return { refused: why.length };
  } finally { w.db.close(); }
}

/** Every ordinary seat is taken by a long run; a landing row and another row were set apart. */
export async function seatsFull(root: string) {
  const w = world(root, new Map());
  try {
    for (let i = 0; i < SEATS; i++) { w.add('long-' + i); await w.only('long-' + i); }
    assert.equal(w.children(), SEATS);
    w.add('a-report'); w.add('landing-repair', { cron: '* * * * *', timeZone: 'UTC', supervisor: 'train-manager' });
    for (const id of ['a-report', 'landing-repair']) w.setApart(id);
    const first = await w.pass(1);
    assert.equal(first.filter(e => e.event === 'deferred' && e.detail?.includes('tick_spawn: 4/4')).length, 2);
    await w.pass(2);
    assert.deepEqual([w.runs.has('landing-repair'), w.runs.has('a-report'), w.children()], [true, false, SEATS + 1], 'the landing row runs, one child more, no second');
    for (let n = 3; n <= 7; n++) { await w.pass(n); assert.equal(w.children(), SEATS + 1); }
    assert.equal(w.cards.length, 1, 'one letter for the whole wait');
    assert.match(w.cards[0]!, /a-report: .*no turn for [5-9] min .*tick_spawn: 5\/4 children/u);
    w.end(id => id === 'landing-repair' || id === 'long-0');
    await w.pass(8);
    assert.deepEqual([w.runs.has('a-report'), w.children() <= SEATS + 1], [true, true], 'a free seat goes to the row that waited');
    return { letter: w.cards[0]!.slice(0, 60) };
  } finally { w.db.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SET-APART-GETS-ITS-TURN', title: 'A row set apart from the pass starts within two passes, with full seats or no starts left, and says so when it waits',
  async run(ctx) {
    try {
      ctx.recorder.event('starts', await startsUsedUp(join(ctx.universeRoot, 'starts')));
      ctx.recorder.event('seats', await seatsFull(join(ctx.universeRoot, 'seats')));
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
  },
}];
