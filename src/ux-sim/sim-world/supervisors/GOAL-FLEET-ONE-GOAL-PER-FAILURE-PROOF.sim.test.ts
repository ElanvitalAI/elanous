// FLEET-CANDIDATES-TRUTH (12-22: 18 recovery PRs repaired a handful of failures — six reports of one worker failure left in one tick).
// Refs differ here on purpose: #50474 folds new batch and worker reports; rows already in the inbox and other refs still come as twins.
// The real place node over a conductor ledger and a real failure inbox. Stand-ins: the host, the launch door, the landed set.
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { failures, recordFailure } from '../../../kit/failure-inbox/index.js';
import { loadFleetConductorPolicy, nodePlace, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const AT = '2026-12-22T00:00:00.000Z', HOUR = 3_600_000, NONE = 0;
type Row = { status?: string; pr?: number; progressAt?: string; batch?: string };

/** One goal per failure line · `null` = an ordinary cell. The key is the goal's short name. */
function world(cells: Record<string, string | null>, rows: Record<string, Row> = {}, over: Partial<ConductorPorts> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'one-per-failure-')), dir = join(root, 'loop-agents', 'fleet-conductor'); roots.push(root); mkdirSync(dir, { recursive: true });
  const id: Record<string, string> = {};
  for (const [name, line] of Object.entries(cells)) {
    if (line === null) { id[name] = `CELL-${name}`; continue; }
    recordFailure(line, { kind: 'loop', ref: `seat-${name}`, evidence: name }, root, 1);
    id[name] = `${name.startsWith('S') ? 'FAIL-STRUCT' : 'FU-RECOVERY'}-${failures(root).find(f => f.ref === `seat-${name}`)!.id}`;
  }
  const names = Object.fromEntries(Object.entries(id).map(([n, i]) => [i, n]));
  const goals = Object.fromEntries(Object.entries(id).map(([name, i]) => [i, { id: i, title: i, done: 'done', version: '0.4.24', kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal', why: '',
    status: 'verified', at: AT, attempts: NONE, triedHosts: [], files: [`docs/${name}.md`], goal: `${i} — implement`, ...rows[name] }]));
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
  writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));
  const sent: string[] = [], landed = new Set<number>(), p = loadFleetConductorPolicy();
  const ports = { mail: () => true, hosts: () => ['pad'], preemptible: () => false, batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 65536, cpus: 32 }), accountPin: () => ({ account: null, why: 'sim' }),
    prView: () => null, missionAvailable: () => ({ door: 'native', why: 'sim' }), failureFacts: () => new Map(failures(root).map(r => [r.id, r])), mergedOnMain: (pr: number) => landed.has(pr),
    launch: (_h: string, _b: string, out: readonly { id: string }[]) => { sent.push(...out.map(g => names[g.id]!)); return { ok: true, detail: 'sim' }; }, ...over } as unknown as ConductorPorts;
  const place = (hours = 0) => { sent.length = 0;
    for (let i = 0; i < 4; i++) nodePlace({ dir, runId: 'sim', now: new Date(Date.parse(AT) + hours * HOUR + i * 60_000), ports,
      policy: { ...p, placement: { ...p.placement, hostBatchesMax: 100, hostCoresPerBatch: 1 }, yield: { ...p.yield, capsuleShare: 0, subagentShare: 0 } } } as ConductorDeps); // 출처: 내부 문서 `SIMKIT` §4 — fixture turns the capsule share off for deterministic placement (was explorationShare)
    return [...sent].sort(); };
  const events = () => readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as Record<string, any>);
  return { place, events, landed, id };
}
const LOST = 'Body hand-tab: failed';

test('C1 · three reports of one failure: one goal leaves, the others wait under its name · other work leaves', () => {
  const w = world({ A: LOST, B: LOST, C: LOST, OTHER: 'Host environment failed pregate', PLAIN: null });
  expect(w.place()).toEqual(['A', 'OTHER', 'PLAIN']);
  expect(w.events().find(e => e.kind === 'same-failure-wait')!.goals).toEqual([{ cell: w.id.B, carrier: w.id.A }, { cell: w.id.C, carrier: w.id.A }]);
});

test('C2 · the open PR of the first holds the second; its landing releases it', () => {
  const w = world({ A: LOST, B: LOST }, { A: { status: 'done', pr: 7, progressAt: AT } });
  expect(w.place(1)).toEqual([]);
  w.landed.add(7);
  expect(w.place(2)).toEqual(['B']);
});

test('E1 · an open PR nobody lands holds the others for the policy window only', () => {
  const hours = loadFleetConductorPolicy().placement.sameFailureWaitHours, rows = { A: { status: 'done', pr: 7, progressAt: AT } };
  expect(world({ A: LOST, B: LOST }, rows).place(hours - 1)).toEqual([]);
  expect(world({ A: LOST, B: LOST }, rows).place(hours + 1)).toEqual(['B']);
  const active = world({ A: LOST, B: LOST }, { A: { status: 'placed', progressAt: AT } });
  expect(active.place(0)).toEqual([]);
  expect(active.place(hours - 1)).toEqual([]);
  expect(active.place(hours + 1)).toEqual(['B']);
});

test('E2 · the same line with another commit or run id is one failure; another count or name is not', () => {
  const w = world({ A: 'merge-base 0c1a64e0da50 failed in run 12345678', B: 'merge-base ffeeddccbbaa failed in run 87654321', C: 'suite failed with 3 errors', D: 'suite failed with 4 errors' });
  expect(w.place()).toEqual(['A', 'C', 'D']);
});

test('E3 · a first goal that failed without a PR holds nobody · an unreadable inbox holds nobody', () => {
  expect(world({ A: LOST, B: LOST }, { A: { status: 'failed', progressAt: AT } }).place(2)).toEqual(['B']);
  expect(world({ A: LOST, B: LOST }, {}, { failureFacts: () => { throw new Error('inbox torn'); } }).place()).toEqual(['A', 'B']);
});

test('C3 · the structural-fix cell of a repeated failure is the same work: twins of either kind wait for one', () => {
  const w = world({ A: LOST, SA: LOST, S1: 'size', S2: 'size', S3: 'overlap' });
  expect(w.place()).toEqual(['S1', 'S3', 'SA']);
});

// CLASH-IS-ITS-OWN-CAUSE (12-24: 51 conflict repairs of 51 PRs waited for one another, because each reads «merge-tree conflict with main»).
describe('conflicts with main', () => {
  const CLASH = 'merge-tree conflict with main ⊕ main', MAIN = 'src/a.test.ts > main is broken here';
  type Pull = { files: string[]; title?: string; line?: string; status?: string; batch?: string };
  function prs(rows: Record<number, Pull>, roster: string[] = [], max?: number) {
    const root = mkdtempSync(join(tmpdir(), 'clash-cause-')), dir = join(root, 'loop-agents', 'fleet-conductor'); roots.push(root); mkdirSync(dir, { recursive: true });
    const p = loadFleetConductorPolicy(), records = new Map<string, unknown>(), goals: Record<string, unknown> = {}, batches: Record<string, unknown> = {}, sent: string[] = [];
    for (const [pr, row] of Object.entries(rows)) {
      const id = `LAND-REPAIR-${pr}`;
      records.set(id, { id, status: 'routed', line: row.line ?? CLASH, ref: pr, goalId: id });
      goals[id] = { id, title: id, done: 'done', version: '0.4.27', kind: 'land-repair', world: 'land', priority: 'P0', route: 'goal', why: '', status: row.status ?? 'verified', at: AT, attempts: NONE, triedHosts: [], goal: `${id} — repair`, ...(row.batch ? { batch: row.batch } : {}) };
      if (row.batch) batches[row.batch] = { id: row.batch, state: 'placed', host: 'pad', goals: [id], placedAt: AT };
    }
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches, pregates: {} }));
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));
    const open = Object.entries(rows).map(([number, r]) => ({ number: Number(number), title: r.title ?? 'x', state: 'OPEN', isDraft: false, headRefName: `b${number}`, headRefOid: 'a'.repeat(40), files: r.files.map(path => ({ path })) }));
    const ports = { hosts: () => ['pad'], preemptible: () => false, batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 65536, cpus: 32 }), accountPin: () => ({ account: null, why: 'sim' }),
      prView: () => null, missionAvailable: () => ({ door: 'native', why: 'sim' }), failureFacts: () => records, openPrs: () => open, boards: () => ['0.4.27'], roster: () => roster,
      launch: (_h: string, _b: string, out: readonly { id: string }[]) => { sent.push(...out.map(g => g.id)); return { ok: true, detail: 'sim' }; } } as unknown as ConductorPorts;
    nodePlace({ dir, runId: 'sim', now: new Date(Date.parse(AT) + 60_000), ports, policy: { ...p, placement: { ...p.placement, hostBatchesMax: 100, hostCoresPerBatch: 1, ...(max === undefined ? {} : { clashRepairsMax: max }) }, yield: { ...p.yield, explorationShare: 0, subagentShare: 0 } } } as ConductorDeps);
    const events = existsSync(join(dir, 'events.jsonl')) ? readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as Record<string, any>) : [];
    const said = events.find(e => e.kind === 'clash-repairs'), num = (ids: string[] = []) => ids.map(i => Number(i.slice(12)));
    return { go: num(said?.go), beside: said?.beside, later: said?.later, held: Object.fromEntries(((events.find(e => e.kind === 'place-tick')?.holds ?? []) as { code: string; goals?: number }[]).filter(h => h.code.endsWith('-cap')).map(h => [h.code, h.goals])), twins: num((events.find(e => e.kind === 'same-failure-wait')?.goals ?? []).map((g: { cell: string }) => g.cell)) };
  }
  test('three PRs that conflict are three goals; three that one broken test of main failed are one', () => {
    expect(prs({ 11: { files: ['a'] }, 12: { files: ['b'] }, 13: { files: ['c'] } })).toEqual({ go: [13, 12, 11], beside: 0, later: 0, held: {}, twins: [] });
    expect(prs({ 11: { files: ['a'], line: MAIN }, 12: { files: ['b'], line: MAIN }, 13: { files: ['c'], line: MAIN } }).twins).toEqual([12, 13]);
  });
  test('two PRs that change one file go one after the other, also when the first is already at work', () => {
    expect(prs({ 11: { files: ['a', 'x'] }, 12: { files: ['x'] }, 13: { files: ['c'] } })).toMatchObject({ go: [13, 12], beside: 1 });
    expect(prs({ 11: { files: ['x'], status: 'placed', batch: 'fc-1' }, 12: { files: ['x'] }, 13: { files: ['c'] } })).toMatchObject({ go: [13], beside: 1 });
  });
  test('what the release asks for goes first, then the newest, and no more than the limit at once', () => {
    const rows = { 11: { files: ['a'], title: 'fix it (CELL-TWO)' }, 12: { files: ['b'] }, 13: { files: ['c'] }, 14: { files: ['d'], title: 'fix it (CELL-ONE)' } };
    expect(prs(rows, ['CELL-ONE', 'CELL-TWO'], 3)).toMatchObject({ go: [14, 11, 13], later: 1, held: { 'clash-cap': 1 } });
    expect(prs({ ...rows, 15: { files: ['e'], status: 'placed', batch: 'fc-1' } }, ['CELL-ONE', 'CELL-TWO'], 3)).toMatchObject({ go: [14, 11], later: 2 });
  });
});
