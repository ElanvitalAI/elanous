// ORGANS-LIVE-FROM-SOURCE sims (대표 12-06 10:5x «바로 실전 투입» · No shadow mode) — the shipped land-repair organ forms its live units
// from its own form.source (the land ledger's refused PRs) and drives real task Elans; a temp state root, a scripted PR world and
// fake Elans; every expectation is a literal.
//   FORM-SURGE   refused PRs in the window: 3 repairable ≥ surge_min 3 → forms · 6 skipped with reasons (train's own next step ·
//                repair lane · green head · draft · head moved · closed) · units carry items [pr] ⊕ probe:pr-ready
//   FORM-BELOW   2 repairable < 3 → no run, reason literal
//   GREEN-HEAD   the same head already has a green pregate receipt → no repair unit (never re-gated)
//   TRIED        a pr@head the organ already ran on is not formed again · a new head is
//   BUDGET       8 repairable · elan_runs_max 6 → the oldest 6
//   LIVE-SCENE   formed units → the live organ starts task Elans through the door (items · done-when on the request) → one dies →
//                the doctor reaps → re-split onto a new Elan → all done → dissolved
//   RUN-NODES    verify ok/fail · autopsy classes a died-Elan run
//   TRIGGER      graphs/triggers/land-repair-organ.yaml: cron · run-doctor primary · train-manager observer · recipes · supervises
import { readGraphFile } from '../../graph-v2/graph-document.js';
import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { findPregateReceipt } from '../../commitment/pregate-receipt-dir.js';
import { readTriggerDecl } from '../../loops/trigger-registry.js';
import type { ElanBrain } from './brain.js';
import { formLandRepairUnits, organMaxTicks, readAttempts, readTried, recordFormed, recordStartedUnits, repairLaneTouched, writeLastRun, type LandRepairFormDeps, type OpenPrFact } from './form-source.js';
import { driveLiveOrgan, type LiveElanEnd, type LiveElanHandle, type LiveElanRequest, type LiveOrganDeps } from './live.js';
import { unitWork } from './live-wiring.js';
import { autopsyOrganRun, verifyOrganRun } from './organ-run-nodes.js';
import { landLedgerRefusedRows } from './sources.js';
import { loadOrgans, type OrganSpec } from './spec.js';
import { emptyBoard, organTick, type OrganState } from './tick.js';

const REPO = join(import.meta.dir, '../../..');
const NOW = new Date('2026-12-06T02:00:00.000Z');
const at = (minAgo: number): string => new Date(NOW.getTime() - minAgo * 60_000).toISOString();
const H = (c: string): string => c.repeat(40);
const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

const shipped = (): OrganSpec => { const o = loadOrgans().find(x => x.name === 'land-repair')!; expect(o.errors).toEqual([]); return o.spec!; };

/** A state root with a land ledger, a repair-lane ledger and a PREGATE-GREEN dir. */
function stateWith(ledger: readonly Record<string, unknown>[], lane: readonly Record<string, unknown>[] = [], green: readonly string[] = []) {
  const root = mkdtempSync(join(tmpdir(), 'organ-from-source-')); roots.push(root);
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  writeFileSync(join(root, 'land-graph', 'ledger.jsonl'), `${ledger.map(r => JSON.stringify(r)).join('\n')}\n`);
  writeFileSync(join(root, 'land-graph', 'repair-lane.jsonl'), lane.map(r => `${JSON.stringify(r)}\n`).join(''));
  const greenDir = join(root, 'PREGATE-GREEN');
  for (const g of green) mkdirSync(join(greenDir, g), { recursive: true });
  return { root, greenDir };
}
function deps(root: string, greenDir: string, prs: Record<number, OpenPrFact | Error>): LandRepairFormDeps & { asked: number[] } {
  const asked: number[] = [];
  return { asked, rows: () => landLedgerRefusedRows(root), laneTouched: (since) => repairLaneTouched(root, since), tried: () => readTried(root, 'land-repair'),
    greenReceipt: (pr, head) => findPregateReceipt(greenDir, pr, head),
    pr: async (pr) => { asked.push(pr); const f = prs[pr]; if (!f) throw new Error(`no PR ${pr}`); if (f instanceof Error) throw f; return f; } };
}
const open = (head: string): OpenPrFact => ({ state: 'OPEN', isDraft: false, headRefOid: head });
const refuse = (pr: number, head: string, minAgo: number, cls: string, owner: string, event: 'decision' | 'refused' = 'decision') =>
  event === 'decision' ? { at: at(minAgo), mode: 'live', pr, head, event: 'decision', action: 'refuse', cls, why: `${cls} why`, next: { owner, action: 'fix' } }
    : { at: at(minAgo), mode: 'live', pr, head, event: 'refused', cls, why: `${cls} why` };

const SURGE = [
  refuse(101, H('a'), 90, 'review-must-fix', 'OP'),
  { at: at(80), pr: 101, head: H('a'), event: 'noticed' },                     // a non-verdict row after the refusal does not hide it
  refuse(102, H('b'), 60, 'ratchet-preflight', 'DSP'),
  refuse(103, H('c'), 30, 'merge-conflict', 'OP', 'refused'),
  refuse(104, H('d'), 50, 'stale-head', 'land-graph'),                        // the train's own next step (finisher pregate)
  refuse(105, H('e'), 40, 'merge-conflict', 'OP'),                            // the repair lane holds it
  refuse(106, H('f'), 35, 'pregate-red', 'OP'),                               // its head is already green
  refuse(107, H('1'), 20, 'review-must-fix', 'OP'),                           // draft now
  refuse(108, H('2'), 15, 'review-must-fix', 'OP'),                           // the head moved
  refuse(109, H('3'), 10, 'review-must-fix', 'OP'),                           // closed
  refuse(110, H('4'), 500, 'review-must-fix', 'OP'),                          // outside the 120 min window
  refuse(111, H('5'), 25, 'review-must-fix', 'OP'), { at: at(5), pr: 111, head: H('5'), event: 'landed' }, // landed since
  { ...refuse(112, H('6'), 5, 'review-must-fix', 'OP'), synthetic: true },    // synthetic
];
const PRS: Record<number, OpenPrFact> = { 101: open(H('a')), 102: open(H('b')), 103: open(H('c')), 105: open(H('e')), 106: open(H('f')),
  107: { state: 'OPEN', isDraft: true, headRefOid: H('1') }, 108: open(H('9')), 109: { state: 'CLOSED', isDraft: false, headRefOid: H('3') } };

test('FORM-SURGE: refused PRs in the window that need a hand form the live organ · the train\'s own, the lane\'s, green, draft, moved and closed ones do not', async () => {
  const s = stateWith(SURGE, [{ at: at(45), pr: 105, head: H('e'), result: 'transient' }, { at: at(400), pr: 101, head: H('a'), result: 'repaired' }], [`106-${H('f').slice(0, 12)}-light`]);
  const d = deps(s.root, s.greenDir, PRS);
  const f = await formLandRepairUnits(shipped(), NOW, d);
  expect(f.form).toBe(true);
  expect(f.reason).toBe('3 repairable unit(s) in 120m ≥ 3');
  expect(f.units.map(u => `${u.id}:${u.items?.join(',')}:${u.doneWhen?.join(',')}`)).toEqual(['101:101:probe:pr-ready', '102:102:probe:pr-ready', '103:103:probe:pr-ready']);
  expect(f.units[0]!.goal).toBe(`PR #101 @ ${H('a').slice(0, 12)} — refused review-must-fix: review-must-fix why`);
  expect(f.skipped).toEqual([
    { pr: 104, why: "the train's own next step (stale-head → land-graph)" },
    { pr: 105, why: 'the repair lane holds it (TRAIN-MANAGER)' },
    { pr: 106, why: `the same head is already green (106-${H('f').slice(0, 12)}-light) — never re-gated` },
    { pr: 107, why: 'draft — its author is on it' },
    { pr: 108, why: 'the head moved since the refusal — the train decides the new head' },
    { pr: 109, why: 'not open (CLOSED)' },
  ]);
  expect(d.asked).toEqual([101, 102, 103, 107, 108, 109]); // gh only after the cheap ledger checks
});

test('FORM-BELOW: fewer repairable units than form.units_at_least → no run', async () => {
  const s = stateWith([refuse(101, H('a'), 90, 'review-must-fix', 'OP'), refuse(102, H('b'), 60, 'ratchet-preflight', 'DSP'), refuse(104, H('d'), 50, 'stale-head', 'land-graph')]);
  const f = await formLandRepairUnits(shipped(), NOW, deps(s.root, s.greenDir, PRS));
  expect([f.form, f.reason, f.units.length]).toEqual([false, '2 repairable unit(s) in 120m < 3', 2]);
});

test('SHIFT-SUB-SURGE: 1 shift + 2 fresh below floor 3 admits only the shift, not the 2 fresh', async () => {
  const s = stateWith([refuse(101, H('a'), 90, 'review-must-fix', 'OP'), refuse(102, H('b'), 60, 'ratchet-preflight', 'DSP'), refuse(103, H('c'), 30, 'ratchet-preflight', 'DSP')]);
  recordFormed(s.root, 'land-repair', at(100), [{ id: '101', head: H('a'), host: 'host-a' }]);
  const f = await formLandRepairUnits(shipped(), NOW, { ...deps(s.root, s.greenDir, PRS), attempts: () => readAttempts(s.root, 'land-repair') });
  expect(f.form).toBe(true);
  expect(f.reason).toBe('2 repairable unit(s) in 120m < 3 · body-shift retry');
  expect(f.units.map(u => u.id)).toEqual(['101']);
});

test('GREEN-HEAD: a head that already has a green pregate receipt is never a repair unit · an older head\'s receipt does not count', async () => {
  const s = stateWith([refuse(101, H('a'), 90, 'pregate-red', 'OP'), refuse(102, H('b'), 60, 'pregate-red', 'OP'), refuse(103, H('c'), 30, 'pregate-red', 'OP')],
    [], [`101-${H('a').slice(0, 12)}-light`, `102-${H('7').slice(0, 12)}-light`]);
  const f = await formLandRepairUnits(shipped(), NOW, deps(s.root, s.greenDir, PRS));
  expect(f.units.map(u => u.id)).toEqual(['102', '103']);
  expect(f.skipped.map(x => x.pr)).toEqual([101]);
  expect(f.form).toBe(false);
});

test('TRIED: the organ does not re-form a pr@head it already ran on · a new head of the same PR is a new unit', async () => {
  const s = stateWith(SURGE);
  recordFormed(s.root, 'land-repair', at(100), [{ id: '101', head: H('a') }, { id: '102', head: H('0') }]);
  const f = await formLandRepairUnits(shipped(), NOW, deps(s.root, s.greenDir, PRS));
  expect(f.units.map(u => u.id)).toEqual(['102', '105', '106', '103']); // oldest refusal first
  expect(f.skipped[0]).toEqual({ pr: 101, why: `the organ already ran on ${H('a').slice(0, 12)}` });
});

test('TRIED-ON-START: only a unit whose Elan started is tried on its head — a refused or never-reached unit forms again', () => {
  const root = mkdtempSync(join(tmpdir(), 'organ-from-source-')); roots.push(root);
  const seen: string[] = [];
  const emit = recordStartedUnits(root, 'land-repair', new Map([['101', H('a')], ['102', H('b')], ['103', H('c')]]), (l) => { seen.push(l.type); });
  emit({ type: 'organ.formed', at: at(3) });
  emit({ type: 'node.started', at: at(2), node: '101' });
  emit({ type: 'signal.sent', at: at(2), kind: 'door-refused', to: 'repairer' }); // 102 never opened
  emit({ type: 'node.started', at: at(1), node: '101' });                        // a re-split of the same unit is one row
  expect(seen).toEqual(['organ.formed', 'node.started', 'signal.sent', 'node.started']);
  expect([...readTried(root, 'land-repair')]).toEqual([`101@${H('a')}`]);
});

test('WALL-TICKS: the drive\'s tick limit follows the organ\'s wall budget plus formation, strict expiry and six early wakes unless one is given', () => {
  expect([organMaxTicks(shipped(), 15_000, null), organMaxTicks(shipped(), 15_000, 40), organMaxTicks(shipped(), 15_000, Number.NaN)]).toEqual([728, 40, 728]);
});

test('BUDGET: more repairable units than elan_runs_max → the oldest elan_runs_max are formed, the rest wait for the next run', async () => {
  const rows = Array.from({ length: 8 }, (_, i) => refuse(200 + i, H(String(i)), 100 - i * 10, 'review-must-fix', 'OP'));
  const prs = Object.fromEntries(rows.map(r => [r.pr, open(r.head)]));
  const s = stateWith(rows);
  const f = await formLandRepairUnits(shipped(), NOW, deps(s.root, s.greenDir, prs));
  expect(f.reason).toBe('8 repairable unit(s) in 120m ≥ 3 · the budget takes 6');
  expect(f.units.map(u => u.id)).toEqual(['200', '201', '202', '203', '204', '205']);
});

test('UNREADABLE: an unreadable ledger is no run with the reason · an unreadable PR is skipped with its reason', async () => {
  const root = mkdtempSync(join(tmpdir(), 'organ-from-source-')); roots.push(root);
  const f = await formLandRepairUnits(shipped(), NOW, deps(root, join(root, 'g'), {}));
  expect([f.form, f.reason, f.unreadable]).toEqual([false, 'source land-ledger-refused unreadable: no land ledger on this state root', 'no land ledger on this state root']);
  const s = stateWith([refuse(101, H('a'), 90, 'review-must-fix', 'OP')]);
  const g = await formLandRepairUnits(shipped(), NOW, deps(s.root, s.greenDir, { 101: new Error('gh: rate limited') }));
  expect(g.skipped).toEqual([{ pr: 101, why: 'unreadable: gh: rate limited' }]);
});

test('LIVE-SCENE: formed units → task Elans start through the door with the PR and probe:pr-ready → one dies → reaped → re-split → dissolved', async () => {
  const sp = shipped();
  expect(sp.level).toBe('live');
  const s = stateWith(SURGE, [{ at: at(45), pr: 105, head: H('e') }], [`106-${H('f').slice(0, 12)}-light`]);
  const f = await formLandRepairUnits(sp, NOW, deps(s.root, s.greenDir, PRS));
  expect(f.form).toBe(true);
  let state: OrganState | null = null; let board = emptyBoard(); let clock = 0; let n = 0;
  const starts: LiveElanRequest[] = []; const opened: string[] = []; const released: string[] = [];
  const brain: ElanBrain = { route: 'terra-default', family: 'codex', channel: 'native', model: 'gpt-terra', why: 'sim', skipped: [] } as unknown as ElanBrain;
  const d: LiveOrganDeps = {
    door: {
      async open(need, _b, start) { opened.push(need.lease); const h = await start(); return 'refused' in h ? h : { body: `elan:${h.elan}`, handle: h }; },
      release(_o, lease) { released.push(lease); },
    },
    async start(req) {
      starts.push(req); n += 1;
      const elan = `elan-${req.template}-${n}`; const dies = n === 2; // the 2nd Elan (PR 102) dies
      const done = new Promise<LiveElanEnd>((ok, die) => setTimeout(() => (dies ? die(new Error(`${elan} process gone`)) : ok({ verdict: 'done', reason: 'probe:pr-ready passed', artifacts: [] })), 5));
      return { elan, done } satisfies LiveElanHandle;
    },
    brainOf: () => brain,
    async tick(facts, now, tdeps) { const r = await organTick(sp, state, facts, board, now, tdeps); state = r.state; board = r.board; return r; },
    emit: () => undefined,
    now: () => new Date(NOW.getTime() + (clock++) * 30_000),
    sleep: (ms) => new Promise(r => setTimeout(r, ms)),
  };
  const r = await driveLiveOrgan({ spec: sp, units: f.units, maxTicks: 30, tickEveryMs: 20 }, d);
  expect(starts.slice(0, 3).map(x => `${x.role}:${x.template}:${x.lease}:${unitWork(x.units).items.join(',')}:${unitWork(x.units).doneWhen.join(',')}:${x.lane}`))
    .toEqual(['repairer:land-repair-task:slot-1:101:probe:pr-ready:slot-1', 'repairer:land-repair-task:slot-2:102:probe:pr-ready:slot-2', 'repairer:land-repair-task:slot-3:103:probe:pr-ready:slot-3']);
  expect(r.elans.map(e => `${e.lease}:${e.end}`)).toEqual(['slot-1:done', 'slot-2:died', 'slot-3:done', 'slot-4:done']);
  expect(r.moves.filter(m => m.kind === 'reap').map(m => `${m.slot}:${m.units?.join(',')}`)).toEqual(['slot-2:102']);
  expect(r.moves.filter(m => m.kind === 'resplit').map(m => `${m.slot}:${m.units?.join(',')}`)).toEqual(['slot-4:102']);
  expect(released.indexOf('slot-2') < opened.indexOf('slot-4')).toBe(true);
  expect(r.dissolved).toBe(true);
  expect([...(r.note?.unitsDone ?? [])].sort()).toEqual(['101', '102', '103']);
});

test('RUN-NODES: verify reads the run report · autopsy classes a run whose Elan died', () => {
  const root = mkdtempSync(join(tmpdir(), 'organ-run-nodes-')); roots.push(root);
  expect(verifyOrganRun(root, 'land-repair', Date.now(), 180)).toEqual({ outcome: 'fail', why: 'no last-run.json' });
  writeLastRun(root, 'land-repair', { outcome: 'running' }); // the previous run's ok was replaced at begin — a run that died here never passes
  expect(verifyOrganRun(root, 'land-repair', Date.now(), 180)).toEqual({ outcome: 'fail', why: 'the run ended without writing its report (last-run.json still «running»)' });
  writeLastRun(root, 'land-repair', { outcome: 'ok', formed: false, reason: '2 repairable unit(s) in 120m < 3' });
  expect(verifyOrganRun(root, 'land-repair', Date.now(), 180)).toEqual({ outcome: 'ok', reason: '2 repairable unit(s) in 120m < 3' });
  writeLastRun(root, 'land-repair', { outcome: 'fail', dissolved: true, elans: [{ end: 'died' }, { end: 'done' }] });
  expect(verifyOrganRun(root, 'land-repair', Date.now(), 180)).toEqual({ outcome: 'fail', why: 'run outcome fail' });
  const a = autopsyOrganRun(root, 'land-repair', NOW);
  expect([a.cls, a.detail, a.seenBefore]).toEqual(['elans-died', '1 task Elan(s) died — the doctor reaped and re-split', 0]);
  expect(autopsyOrganRun(root, 'land-repair', NOW).seenBefore).toBe(1);
});

test('TRIGGER: land-repair-organ runs live on the HQ every 30 min · run-doctor primary · TRAIN-MANAGER observer · recipes · supervises', () => {
  const decl = readTriggerDecl('graphs/triggers/land-repair-organ.yaml', REPO);
  expect([decl.cron, decl.owner, decl.supervisor, decl.goal.path, 'legacy' in decl, 'scope' in decl]).toEqual(['7,37 * * * *', 'RUN-DOCTOR', 'run-doctor', '{stateRoot}/elan/organs/land-repair/last-run.json', false, false]);
  const g = readGraphFile(join(REPO, 'graphs/triggers/land-repair-organ.yaml')) as { supervisors: { ref: string; role: string }[]; nodes: { node_id: string; kind: string; recipe?: string }[] };
  expect(g.supervisors.map(x => `${x.ref}:${x.role}`)).toEqual(['loop:run-doctor@1:primary', 'loop:train-manager@1:observer']);
  expect(g.nodes.map(x => `${x.node_id}:${x.kind}`)).toEqual(['run:agent', 'verify:judge', 'autopsy:agent', 'done:gate', 'failed:gate']);
  const recipes = parse(readFileSync(join(REPO, 'graphs/triggers/recipes.yaml'), 'utf8')) as Record<string, { command: string }>;
  expect(recipes['land-repair-organ-run']!.command).toContain('organ-run-nodes.ts begin land-repair && bun'); expect(recipes['land-repair-organ-run']!.command).toContain('elan organs --run land-repair --json');
  expect(recipes['land-repair-organ-verify']!.command).toContain('organ-run-nodes.ts verify land-repair');
  const rd = parse(readFileSync(join(REPO, 'graphs/loop-agents/run-doctor/agent.yaml'), 'utf8')) as { supervises: { graph: string }[] };
  expect(rd.supervises.map(x => x.graph)).toContain('land-repair-organ');
  expect(shipped().supervisor?.ref).toBe('run-doctor');
});
