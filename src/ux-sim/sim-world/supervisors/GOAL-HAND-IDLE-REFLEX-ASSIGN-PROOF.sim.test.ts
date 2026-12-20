import { afterEach, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fedStatePath, recordFact } from '../../../fed-state/ledger.js';
import { handPoolGraphTick } from '../../../kit/hand-pool-scale/node.js';
import { loadIncidentPolicy, readIncidents, tick } from '../../../kit/incident/index.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { collectFacts } from '../../../kit/pipeline-check/probes.js';
import type { Cell, DspDeps, Hand, Hint } from '../../../loop-agent/bodies/hand-steward.js';
import { triggerRegistryPath } from '../../../loops/trigger-ledger-read.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true }); });
const now = new Date('2026-12-20T16:00:00Z');
const ago = (min: number) => new Date(+now - min * 60_000).toISOString();

function scene(silence = 10, n = 3) {
  const root = mkdtempSync(join(tmpdir(), 'idle-reflex-'));
  roots.push(root);
  const home = join(root, 'loop-agents', 'dsp');
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'last-tick.json'), JSON.stringify({ at: ago(silence) }));
  const db = new Database(triggerRegistryPath(root));
  db.exec('CREATE TABLE graph_trigger_fires(graph_id TEXT, updated_at TEXT, error TEXT)');
  db.query("INSERT INTO graph_trigger_fires VALUES ('dsp-agent', ?, 'deferred: run_concurrency.tick_spawn')").run(ago(2));
  db.close();
  const hands: Hand[] = Array.from({ length: n }, (_, i) => ({ seat: 'HAND-' + i, since: Date.parse(ago(10)), state: 'idle' }));
  for (const h of hands) recordFact({ ts: ago(8), type: 'work', seat: h.seat, state: 'empty' }, fedStatePath(root));
  const cells: Cell[] = ['OTHER','PR','LEASE','Z','B','A'].map((id, rank) =>
    ({ id, rank, title: id, isMust: rank > 0, status: 'yellow', paths: [], openPrs: id === 'PR' ? [7] : [] })).reverse();
  const hints: Record<string, Hint> = {}, wakes: string[] = [];
  const deps: DspDeps = {
    readHands: () => hands, readCells: () => ({ version: 'sim', cells }), readHints: () => ({ ...hints }),
    hint(cell, seat) { hints[cell] = { seat, until: ago(-30) }; }, unhint: () => false,
    modelFor: () => ({ line: '', tier: '' }), post: () => 1, wake(seat, cell) { wakes.push(cell + '@' + seat); return 'ok'; },
    decide() { throw new Error('Brain on reflex path'); },
  };
  const incidents = { stateRoot: root, policy: loadIncidentPolicy().policy! };
  const leases = () => new Map([['LEASE', { seat: 'OTHER' }]]);
  const run = () => handPoolGraphTick('live', { root, now, deps, incidents, leases }, async () => ({ outcome: 'ok' }));
  const measure = async () => (await collectFacts(loadPipelineCheckPolicy(undefined, d => d),
    { stateRoot: root, seatState: root, elanousHome: root, gitDir: root },
    { now: () => now, hosts: () => [], exec: async () => null, prevBranches: () => [] })).measures.idle_hands;
  return { run, measure, cells, hands, hints, wakes, home, incidents, root, deps };
}

test('10m silent, three MUST assignments in rank order through DSP, skipping PR and lease', async () => {
  const w = scene();
  await w.run();
  expect(w.wakes).toEqual(['Z@HAND-0', 'B@HAND-1', 'A@HAND-2']);
  expect(await w.measure()).toBe(3);
  const rows = readFileSync(join(w.home, 'idle-hands.jsonl'), 'utf8').trim().split('\n');
  expect(rows).toHaveLength(3);
  for (const line of rows) expect(JSON.parse(line)).toMatchObject({ reason: 'reflex-fallback', ok: true, dsp: { cause: 'cap', lastTick: ago(10) } });
  const current = () => readIncidents(w.incidents).find(i => i.key === 'idle_hands')!;
  expect(current().owner).toBe('DSP');
  for (const holder of ['TC', 'OP']) {
    tick(w.incidents, new Date(Date.parse(current().meta.deadlineAt) + 1));
    expect(current().meta.holder).toBe(holder);
  }
});

test('DSP answers, busy turn, fresh request or open claim suppress fallback', async () => {
  const w = scene(1, 4);
  w.hints.OTHER = { seat: 'HAND-0', until: ago(-10) };
  w.hands[1] = { ...w.hands[1]!, state: 'working' };
  w.hands[2] = { ...w.hands[2]!, cell: 'BUSY' };
  for (const [state, age] of [['claimed', 4], ['empty', 3]] as const)
    recordFact({ type: 'work', ts: ago(age), seat: 'HAND-3', state }, fedStatePath(w.root));
  await w.run();
  expect(w.wakes).toEqual([]);
  expect(await w.measure()).toBe(0);
});

test('no ready supply measures zero, DSP silence still reaches TC at 15m', async () => {
  const w = scene(15);
  w.cells.length = 0;
  await w.run();
  expect(w.wakes).toEqual([]);
  expect(await w.measure()).toBe(0);
  expect(readIncidents(w.incidents)).toMatchObject([{ owner: 'TC', key: 'dsp-silent' }]);
});

test('brain tags exclude an incompatible hand, liveness does not disable fallback', async () => {
  const w = scene(20);
  w.hands[0] = { ...w.hands[0]!, host: 'sim', brainFamily: 'excluded' };
  w.deps.readHostBrains = () => ({ sim: [] });
  await w.run();
  expect(w.wakes).toEqual(['Z@HAND-1', 'B@HAND-2']);
});

test('cap does not mask backlog, and answered pulls stay closed after hint removal', async () => {
  const w = scene(10, 6);
  for (const id of ['C', 'D']) w.cells.push({ id, title: id, rank: 7, status: 'yellow', paths: [] });
  await w.run();
  expect(await w.measure()).toBe(6);
  expect(w.wakes).toHaveLength(5);
  for (const id of Object.keys(w.hints)) delete w.hints[id];
  await w.run();
  expect(await w.measure()).toBe(1);
  expect(w.wakes.at(-1)).toEndWith('@HAND-5');
});

test('DSP answer racing the fallback is preserved at the hand lock', async () => {
  const w = scene(10, 1);
  w.deps.dispatchBlock = (seat, _now, fresh) => {
    if (fresh) w.hints.OTHER = { seat, until: ago(-10) };
    return null;
  };
  await w.run();
  expect(w.wakes).toEqual([]);
  expect(Object.keys(w.hints)).toEqual(['OTHER']);
});

for (const reason of ['brain', 'budget']) test(`DSP silence records ${reason} evidence`, async () => {
  const w = scene(16, 1);
  const db = new Database(triggerRegistryPath(w.root));
  db.exec('DELETE FROM graph_trigger_fires');
  db.close();
  if (reason === 'brain') writeFileSync(join(w.home, 'elan-brain.jsonl'), JSON.stringify({ at: ago(1), blocked: 'unavailable' }));
  else writeFileSync(join(w.home, 'threads.json'), JSON.stringify({ at: ago(1), budget: { deferred: 1 } }));
  await w.run();
  expect(readIncidents(w.incidents).find(i => i.key === 'dsp-silent')?.meta.detail).toContain(reason);
});
