// The hands sit on other hosts and the pass that looks for the idle ones was cut before it answered: from 12-16 to 12-29 nobody was woken.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { measureIdleKpi, observeIdleKpi } from '../fed-state/idle-kpi-live.js';
import { idleSeatsFromPanes } from '../kit/els-idle/index.js';
import { evaluatePredicate, idleWorkTargets, type ConditionProbes, type Predicate } from './trigger-conditions.js';
import { conditionAnswers, openTriggerRegistry, registerTrigger, tickTriggers, type TriggerDecl, type TriggerTickDeps } from './trigger-registry.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const T0 = Date.parse('2026-12-29T00:00:00Z'), A_MINUTE = 60_000;
const pred = { kind: 'idle-with-open-cell', status: 'yellow', idleMin: 15, readyFrom: 'fed-kpi', exclude: ['OP'] } as Extract<Predicate, { kind: 'idle-with-open-cell' }>;
const probes = (over: Partial<ConditionProbes>): ConditionProbes => ({ now: () => new Date(T0), watch: async () => null, mtimeMs: () => null, readJson: () => undefined, readLines: () => [],
  cells: async () => [], idleSeats: async () => [], landedCount: async () => 0, handsUpCount: async () => 0, publishedVersions: async () => [], installedVersion: async () => null, ...over });
const ask = (p: ConditionProbes) => evaluatePredicate(pred, p, { expand: s => s, sinceIso: new Date(T0).toISOString() });

test('a hand idle on another host is a target, and a host that did not answer is named', async () => {
  const seen = await ask(probes({ idleSeats: async () => { throw new Error('this host alone was asked'); },
    idleSeatsAllHosts: async () => ({ seats: [{ seat: 'HAND-1', sinceMs: T0 - 20 * A_MINUTE }, { seat: 'HAND-2', sinceMs: T0 - 40 * A_MINUTE }], unread: ['far'] }),
    cells: async () => [{ id: 'CELL-A', status: 'yellow', owner: 'HAND-1' }], idleWithWork: async () => [{ seat: 'HAND-2', sinceMs: T0 - 40 * A_MINUTE }] }));
  expect(seen.met).toBe(true);
  expect(seen.evidence).toBe('idle with work: HAND-1(CELL-A · idle 20m), HAND-2(work next · idle 40m) · not read: far');
});

test('the work question is asked of the seats that are idle long enough and not excluded, and of nobody when there is none', async () => {
  const asked: string[][] = [];
  const idleWithWork = async (only?: ReadonlySet<string>) => { asked.push([...only!]); return []; };
  const seats = [{ seat: 'HAND-1', sinceMs: T0 - 20 * A_MINUTE }, { seat: 'HAND-2', sinceMs: T0 - 5 * A_MINUTE }, { seat: 'OP', sinceMs: T0 - 90 * A_MINUTE }];
  await idleWorkTargets(pred, probes({ idleSeats: async () => seats, idleWithWork }), T0);
  expect(asked).toEqual([['HAND-1']]);
  const none = await ask(probes({ idleSeats: async () => seats.slice(1), idleWithWork, cells: async () => { throw new Error('the board was read for nobody'); } }));
  expect(none).toMatchObject({ met: false, evidence: 'no idle seat with open or ready work' });
  expect(asked).toHaveLength(1);
});

test('the KPI reading for some seats gives those seats the same answer', async () => {
  const pane = (seat: string, state: string) => ({ seat, state, sinceMs: T0 - 30 * A_MINUTE });
  const asked: string[] = [];
  const read = async () => ({ panes: [pane('HAND-1', 'IDLE'), pane('HAND-2', 'IDLE'), pane('HAND-3', 'IDLE'), pane('HAND-4', 'WORKING')], cells: [{ owner: 'HAND-3', status: 'yellow' }], leases: [], nowMs: T0,
    isHand: (s: string) => s.startsWith('HAND'), hasWork: (s: string) => { asked.push(s); return s !== 'HAND-2'; } });
  const all = (await observeIdleKpi(new Date(T0), read))!;
  expect(all.idleWithWork.map(h => h.seat)).toEqual(['HAND-1']);
  asked.length = 0;
  for (const seat of ['HAND-1', 'HAND-2', 'HAND-3', 'HAND-4']) {
    const one = await measureIdleKpi(new Date(T0), read, new Set([seat]));
    expect(one.idleWithWork).toEqual(all.idleWithWork.filter(h => h.seat === seat));
    expect(one.stalledHolders).toEqual(all.stalledHolders.filter(h => h.seat === seat));
  }
  expect(asked).toEqual(['HAND-1', 'HAND-2', 'HAND-3']);
  expect((await measureIdleKpi(new Date(T0), read, new Set(['HAND-3']))).holdersWithWork!.map(h => h.seat)).toEqual(['HAND-3']);
  const blind = async () => ({ ...await read(), cells: [], hasWork: () => { throw new Error('the panes could not be read'); } });
  expect(await observeIdleKpi(new Date(T0), blind)).toBeNull();
  await expect(measureIdleKpi(new Date(T0), blind, new Set(['HAND-1']))).rejects.toThrow('no answer to «has work» for HAND-1: Error: the panes could not be read');
});

test('a cell owned by a helper of a seat, or by a name that is no seat, does not stop the reading', async () => {
  const canon = (seat: string) => { if (!/^[A-Z][A-Z0-9_-]{0,63}$/.test(seat)) throw new Error('invalid seat ID'); return seat; };
  const read = async () => ({ panes: ['HAND-1', 'HAND-2'].map(seat => ({ seat, state: 'IDLE', sinceMs: T0 - 30 * A_MINUTE })), leases: [], nowMs: T0, canon, isHand: () => true, hasWork: () => true,
    cells: [{ owner: 'OP/a52b', status: 'yellow' }, { owner: 'HAND-2/helper', status: 'yellow' }, { owner: '한글 이름', status: 'red' }] });
  const seen = await measureIdleKpi(new Date(T0), read);
  expect(seen.idleWithWork.map(h => h.seat)).toEqual(['HAND-1']);
  expect(seen.stalledHolders.map(h => h.seat)).toEqual(['HAND-2']);
});

test('the closed pane of an earlier run does not hide an idle seat; a seat with only closed panes is not idle', () => {
  const pane = (seat: string, state: string, since: number) => ({ seat, status: { state, since } });
  expect(idleSeatsFromPanes([pane('HAND-1', 'IDLE', 100), pane('HAND-1', 'EXITED', 900), pane('HAND-2', 'EXITED', 100), pane('HAND-3', 'IDLE', 5), pane('HAND-3', 'WORKING', 6)]))
    .toEqual([{ seat: 'HAND-1', sinceMs: 100 }]);
});

test('a pass that is cut or fails says so in the answer of its row, writes one letter an episode, and the next answer clears it', async () => {
  const state = mkdtempSync(join(tmpdir(), 'no-answer-')); dirs.push(state);
  const db = openTriggerRegistry(state);
  const decl: TriggerDecl = { graphId: 'sim-idle', file: 'graphs/triggers/sim-idle.yaml', owner: 'SIM-OWNER', condition: { predicate: pred, cooldownMin: 10 }, timeZone: 'UTC',
    goal: { kind: 'file-mtime', path: '{stateRoot}/goal.json' }, goalDeadlineMin: 5, maxAttempts: 3, backoffSec: [60], cutoverAfter: 0, staleAfterMin: 30 } as unknown as TriggerDecl; // 출처: #44264 the declaration in trigger-row-isolate.sim.test.ts
  registerTrigger(db, decl, { now: new Date(T0) });
  const cards: string[] = []; const alive = new Set<number>(); let pid = 100, broken = false, started = '';
  const at = (min: number) => new Date(T0 + min * A_MINUTE);
  const tick = (min: number, only?: string) => tickTriggers(db, { now: () => at(min), vars: { seatState: state, stateRoot: state }, scheduleAction: async () => {},
    postCard: async (_to: string, body: string) => { cards.push(body); return 'card'; }, runGraph: async (_d: unknown, _i: unknown, runId: string) => ({ status: 'done', runId }),
    probes: probes({ now: () => at(min), idleSeats: async () => { if (broken) throw new Error('els is away'); return []; } }),
    ...(only ? {} : { isolate: { policy: { budgetMs: 600, quarantineAfter: 2, releaseAfter: 3, childTimeoutMs: 240_000 }, launch: async () => { alive.add(++pid); started = at(min).toISOString(); return { pid, pidStartedAt: started }; }, // 출처: #44264 the policy in trigger-row-isolate.sim.test.ts
      alive: (p: number) => alive.has(p), stop: (p: number) => { alive.delete(p); return 'stopped'; } } }) } as unknown as TriggerTickDeps, only ? { only } : {});
  await tick(0);
  const good = 'no idle seat with open or ready work';
  expect(conditionAnswers(db).get('sim-idle')).toBe(good);
  db.query('UPDATE graph_trigger_isolation SET isolated = 1').run();
  if (!db.query('SELECT 1 FROM graph_trigger_isolation WHERE isolated = 1').get()) db.query("INSERT INTO graph_trigger_isolation (graph_id, isolated, updated_at) VALUES ('sim-idle', 1, ?)").run(at(0).toISOString());
  await tick(2); await tick(8);
  expect(conditionAnswers(db).get('sim-idle')).toBe(`no answer, 1 in a row since ${at(8).toISOString()}: its pass was cut after 360s (limit 240s) · the last answer was: ${good}`);
  expect(cards).toEqual([]);
  await tick(14); await tick(20);
  expect(conditionAnswers(db).get('sim-idle')).toStartWith(`no answer, 3 in a row since ${at(8).toISOString()}: `);
  expect(conditionAnswers(db).get('sim-idle')).toEndWith(`the last answer was: ${good}`);
  expect(cards).toHaveLength(1);
  broken = true; await tick(21, 'sim-idle');
  expect(conditionAnswers(db).get('sim-idle')).toContain('4 in a row');
  expect(conditionAnswers(db).get('sim-idle')).toContain('els is away');
  broken = false; await tick(22, 'sim-idle');
  expect(conditionAnswers(db).get('sim-idle')).toBe(good);
  broken = true; await tick(23, 'sim-idle');
  expect(conditionAnswers(db).get('sim-idle')).toStartWith('no answer, 1 in a row');
  db.close();
}, 30_000);
