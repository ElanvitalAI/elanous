// FLEET-CANDIDATES-TRUTH (12-22: «38 harvested, 0 PRs» and «49 passed, 1 landed» had to be counted by hand). The real harvest node over a
// conductor ledger. Stand-ins: the mission reply, GitHub's PR view, the landed set.
import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { FunnelRow } from '../../../kit/fleet-conductor/harvest-funnel.js';

const NONE = 0;
const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const policy = loadFleetConductorPolicy(), HEAD = 'b'.repeat(40);
type Outcome = { goal: string; class: string; reason?: string; failureClass?: string };
function world(batches: Array<[string, Outcome[]]>, goals: Record<string, object> = {}, old?: object) {
  const root = mkdtempSync(join(tmpdir(), 'funnel-')), dir = join(root, 'state', 'conductor'); roots.push(root); mkdirSync(dir, { recursive: true });
  const at = '2026-12-22T00:00:00.000Z';
  const goal = (id: string, over: object = {}) => ({ id, version: '0.4.24', kind: 'implement', world: 'ops', priority: 'P0', title: id, done: 'works', route: 'goal', why: '', status: 'failed', attempts: NONE, at, triedHosts: [], ...over });
  const rows = Object.fromEntries(batches.map(([finishedAt, outcomes], i) => [`B${i}`, { id: `B${i}`, host: 'pad', goals: outcomes.map(o => o.goal), at, state: 'harvested', finishedAt,
    outcomes: outcomes.map(o => ({ reason: '', wallMin: 1, peakRssMb: null, body: 'child-harness', ...o })) }]));
  const all = Object.fromEntries(batches.flatMap(([, os], i) => os.map(o => [o.goal, goal(o.goal, { batch: `B${i}`, ...goals[o.goal] })])));
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: all, batches: rows, pregates: { 11: { pr: 11, state: 'handled', why: 'LIGHT_PASS_NOT_FULL_GATE', tried: [], requeues: 0, at }, 12: { pr: 12, state: 'red', why: 'RED', tried: [], requeues: 0, at } } }));
  if (old) writeFileSync(join(dir, 'harvest-funnel.json'), JSON.stringify(old));
  const landed = new Set<number>();
  const ports = { hosts: () => ['pad'], mail: () => true, readBatch: () => null, prReady: () => true, mergedOnMain: (pr: number) => landed.has(pr),
    prView: () => ({ state: 'OPEN', isDraft: true, head: HEAD, labels: [] }) } as unknown as ConductorPorts;
  const tick = (now: string) => { const d: ConductorDeps = { now: new Date(now), dir, runId: 'sim', policy, ports }; nodeHarvest(d);
    return (JSON.parse(readFileSync(join(dir, 'harvest-funnel.json'), 'utf8')) as { rows: FunnelRow[] }).rows; };
  const events = () => !existsSync(join(dir, 'events.jsonl')) ? [] : readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(x => JSON.parse(x)).filter(e => e.kind === 'harvest-funnel');
  return { tick, events, landed };
}
const HOUR: Array<[string, Outcome[]]> = [['2026-12-22T04:10:00.000Z', [{ goal: 'PASSED', class: 'pr' }, { goal: 'RED', class: 'pr' }, { goal: 'NAMED', class: 'preflight', failureClass: 'isolation-refusal', reason: 'gate PASS\nCHILD_RESULT NAMED pr=13 head=x' }]],
  ['2026-12-22T04:40:00.000Z', [{ goal: 'WAITS', class: 'agent-fail', failureClass: 'hq-ship' }, { goal: 'THERE', class: 'verified-elsewhere' }, { goal: 'SPLIT', class: 'agent-fail', failureClass: 'child-needs-decompose' }, { goal: 'SPLIT2', class: 'agent-fail', failureClass: 'child-needs-decompose' }, { goal: 'LOST', class: 'lost' }]]];
const GOALS = { PASSED: { pr: 11, status: 'done' }, RED: { pr: 12, status: 'done' }, WAITS: { status: 'ship' } };

test('C1 · one row an hour names every stage, and the reasons of the empty hands', () => {
  const [row] = world(HOUR, GOALS).tick('2026-12-22T04:50:00Z');
  expect(row).toEqual({ hour: '2026-12-22T04', harvested: 8, finished: 5, opened: 3, checked: 1, landed: 0, prs: [11, 12, 13],
    unfinished: [{ reason: 'asks-to-split', goals: 2 }, { reason: 'host-lost', goals: 1 }] });
});

test('C2 · a PR that lands later moves its own hour, and a closed hour is announced once', () => {
  const w = world(HOUR, GOALS);
  w.tick('2026-12-22T04:50:00Z');
  expect(w.events()).toHaveLength(0);
  w.landed.add(12);
  expect(w.tick('2026-12-22T05:05:00Z')[0]).toMatchObject({ checked: 2, landed: 1 });
  w.tick('2026-12-22T05:15:00Z');
  expect(w.events().map(e => [e.hour, e.landed])).toEqual([['2026-12-22T04', 1]]);
});

test('E1 · old rows stay as they were; the hour at the edge is never replaced by a part of itself', () => {
  const past: FunnelRow = { hour: '2026-12-20T01', harvested: 9, finished: 4, opened: 3, checked: 2, landed: 2, unfinished: [], prs: [] };
  const w = world([['2026-12-21T04:10:00.000Z', [{ goal: 'A', class: 'lost' }]], ['2026-12-21T04:55:00.000Z', [{ goal: 'B', class: 'lost' }]]], {}, { at: '2026-12-22T04:00:00.000Z', rows: [past] });
  expect(w.tick('2026-12-22T04:50:00Z').map(r => [r.hour, r.harvested])).toEqual([['2026-12-20T01', 9], ['2026-12-21T04', 2]]);
});

test('E2 · a goal harvested twice in an hour counts once, by its last result · an idle fleet writes no row', () => {
  const twice = world([['2026-12-22T04:10:00.000Z', [{ goal: 'A', class: 'lost' }]], ['2026-12-22T04:30:00.000Z', [{ goal: 'A', class: 'verified-elsewhere' }]]]);
  expect(twice.tick('2026-12-22T04:50:00Z')).toMatchObject([{ harvested: 1, finished: 1, unfinished: [] }]);
  expect(world([]).tick('2026-12-22T04:50:00Z')).toEqual([]);
});
