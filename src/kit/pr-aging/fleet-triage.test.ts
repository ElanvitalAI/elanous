// PR-TRIAGE-FLEET-ORGAN: the fleet step of the PR triage organ. Replays the 12-09 night — 173 manual closes, 16 of them the
// false-positive class «same cell = duplicate» — as fixed rules: duplicate = same patch-id only · «already in main» from a real
// merge-tree · grey zone → agy judge · protections never overridden. Expectations are independent literals.
import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  applyFleet, fleetDue, fleetFactsCommand, fleetTriageRows, parseFleetFacts, parseFleetTriagePolicy, parseJudgeVerdicts,
  type FleetEffects, type FleetFacts, type FleetPr, type JudgeItem,
} from './fleet-triage.js';
import { cleanupOf } from './cleanup.js';
import { elapsedBudget, TriageAnswers, TriageUnanswered } from './triage-answers.js';
import { runTriageShards } from './triage-run.js';
import { standingJobs } from '../pr-triage/node.js';
import { livePrTriagePolicy, type TriagePr, prAgingPolicyPath } from './index.js';

import { simWorldScenarios } from '../../ux-sim/sim-world/fleet/pr-triage-fleet-organ.js';
import type { SimWorldScenarioContext } from '../../ux-sim/sim-world/types.js';

const POL = parseFleetTriagePolicy(readFileSync(prAgingPolicyPath(), 'utf8'));
const CLOSE = ['green', 'done'];
const NOW = new Date('2026-12-10T00:00:00Z');
const h = (n: number) => `${n}`.padEnd(40, 'a');
const mk = (o: Partial<FleetPr> & { pr: number }): FleetPr => ({
  head: h(o.pr), base: 'main', headRef: `OP/x-${o.pr}`, author: 'joosung80', title: `pr ${o.pr}`, draft: true, labels: [], idleHours: 100, green: false,
  triageCls: 'wait', cell: null, queued: false, ridingTrain: false, stackParent: false, ...o,
});
const fact = (pr: number, o: Partial<FleetFacts> = {}): FleetFacts => ({ pr, head: h(pr), mergeBase: 'b'.repeat(40), nfiles: 2, patchId: `p${pr}`, patchIdInMain: false, inMain: false, conflict: false, ...o });

describe('policy', () => {
  test('the live triage.fleet section parses and names a routed purpose (never a host literal)', () => {
    expect(POL.routePurpose).toBe('pregate');
    expect(POL.judge.agent).toBe('agy');
    expect(POL.closePerRun).toBeGreaterThan(0);
  });
  test('due daily, or sooner when the open set is over the threshold', () => {
    const t = NOW.getTime();
    expect(fleetDue(null, 10, POL, t).due).toBe(true);
    expect(fleetDue(t - 3_600_000, 10, POL, t).due).toBe(false);
    expect(fleetDue(t - (POL.burstCooldownHours + 0.1) * 3_600_000, POL.openPrsOver + 1, POL, t).due).toBe(true);
    expect(fleetDue(t - POL.everyHours * 3_600_000, 0, POL, t).due).toBe(true);
  });
});

test('malformed git fact fields stay unknown instead of becoming zero or false', () => {
  const head = 'a'.repeat(40), base = 'b'.repeat(40);
  const line = (count: string, patch: string, inMain: string) => `F\t1\t${head}\t${base}\t${count}\t-\t${patch}\t${inMain}\t0`;
  expect(parseFleetFacts(line('0', '0', '0')).get(1)?.nfiles).toBe(0);
  expect(parseFleetFacts(line('unknown', '0', '0')).has(1)).toBe(false);
  expect(parseFleetFacts(line('', '0', '0')).has(1)).toBe(false);
  expect(parseFleetFacts(line('1', 'unknown', '0')).has(1)).toBe(false);
  expect(parseFleetFacts(line('1', '0', 'unknown')).has(1)).toBe(false);
});

describe('git facts on a real repository', () => {
  test('in-main (merge-tree) · same patch-id twice · conflict — from refs/pull/*/head', () => {
    const root = mkdtempSync(join(tmpdir(), 'fleet-facts-'));
    const git = (cwd: string, ...a: string[]) => { const r = spawnSync('git', a, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
    try {
      const w = join(root, 'w'); const origin = join(root, 'origin.git'); const clone = join(root, 'clone');
      git(root, 'init', '-q', '--bare', origin); git(root, 'init', '-q', '-b', 'main', w);
      writeFileSync(join(w, 'a.txt'), 'one\n'); writeFileSync(join(w, 'b.txt'), 'base\n'); git(w, 'add', '.'); git(w, 'commit', '-qm', 'base');
      const base = git(w, 'rev-parse', 'HEAD');
      // PR 1: a change main later receives as its own commit (already in main)
      git(w, 'checkout', '-qb', 'p1'); writeFileSync(join(w, 'a.txt'), 'one\ntwo\n'); git(w, 'commit', '-qam', 'p1');
      // PR 2 and PR 3: the identical change on two branches (same patch-id)
      git(w, 'checkout', '-q', base); git(w, 'checkout', '-qb', 'p2'); writeFileSync(join(w, 'c.txt'), 'new\n'); git(w, 'add', '.'); git(w, 'commit', '-qm', 'p2');
      git(w, 'checkout', '-q', base); git(w, 'checkout', '-qb', 'p3'); writeFileSync(join(w, 'c.txt'), 'new\n'); git(w, 'add', '.'); git(w, 'commit', '-qm', 'p3 same change');
      const packs = join(w, 'src/ux-sim/worlds/packs/fleet');
      const register = (file: string, subject: string) => {
        mkdirSync(packs, { recursive: true });
        writeFileSync(join(packs, file), 'scenarios:\n  - id: UNIQUE-SCENE\n');
        git(w, 'add', '.'); git(w, 'commit', '-qm', subject);
      };
      git(w, 'checkout', '-qb', 'scene');
      register('candidate.yaml', 'candidate');
      // PR 4: conflicts with main's b.txt
      git(w, 'checkout', '-q', base); git(w, 'checkout', '-qb', 'p4'); writeFileSync(join(w, 'b.txt'), 'theirs\n'); git(w, 'commit', '-qam', 'p4');
      git(w, 'checkout', '-q', 'main'); writeFileSync(join(w, 'a.txt'), 'one\ntwo\n'); writeFileSync(join(w, 'b.txt'), 'ours\n'); git(w, 'commit', '-qam', 'main lands p1 + edits b');
      register('landed.yaml', 'Ship (SHIPPED-CELL) (#123)');
      git(w, 'push', '-q', origin, 'main', 'p1:refs/pull/1/head', 'p2:refs/pull/2/head', 'p3:refs/pull/3/head', 'p4:refs/pull/4/head', 'scene:refs/pull/5/head');
      git(root, 'clone', '-q', origin, clone);
      const r = spawnSync('sh', ['-c', fleetFactsCommand(clone, [1, 2, 3, 4, 5, 9], 30, new Map([[2, 'SHIPPED-CELL'], [3, 'SHIPPED-CELL-X']]))], { encoding: 'utf8' });
      expect(r.status).toBe(0);
      const f = parseFleetFacts(r.stdout);
      expect(f.get(1)!.inMain).toBe(true);
      expect(f.get(2)!.inMain).toBe(false);
      expect(f.get(2)!.patchId).toBe(f.get(3)!.patchId);
      expect(f.get(2)!.patchId).not.toBe('');
      expect(f.get(4)!.conflict).toBe(true);
      expect(f.get(2)?.landed).toBe('cell SHIPPED-CELL');
      expect(f.get(3)?.landed).toBeUndefined();
      expect(f.get(5)?.landed).toBe('scene fleet/UNIQUE-SCENE');
      expect(f.has(9)).toBe(false); // no such ref → no facts → never closed by facts
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('remote fact validation', () => {
  test('malformed fact fields never become an in-main answer', () => {
    const good = ['F', '7', 'a'.repeat(40), 'b'.repeat(40), '2', 'c'.repeat(40), '0', '1', '0'];
    expect(parseFleetFacts(good.join('\t')).get(7)?.inMain).toBe(true);
    for (const [column, bad] of [[4, 'unknown'], [4, '-1'], [5, 'bad'], [6, 'unknown'], [7, 'unknown'], [8, 'unknown'], [8, '1']] as const) {
      const broken = [...good]; broken[column] = bad;
      expect(parseFleetFacts(broken.join('\t')).has(7)).toBe(false);
    }
  });
});

describe('classification', () => {
  test('in-main never closes a GREEN or queued head', () => {
    const rows = fleetTriageRows([mk({ pr: 1, green: true, idleHours: 2 }), mk({ pr: 2, queued: true })], new Map([[1, fact(1, { inMain: true })], [2, fact(2, { patchIdInMain: true })]]), POL, CLOSE);
    expect(rows.map(r => [r.pr, r.cls, r.protectedBy.length])).toEqual([[1, 'in-main', 1], [2, 'in-main', 1]]);
  });
  test('12-09 false positive replay: same cell, different patch → not a duplicate', () => {
    const cell = { id: 'ACP-PARITY', status: 'yellow', movedHours: 100 };
    const rows = fleetTriageRows([mk({ pr: 10, cell, triageCls: 'land', idleHours: 10 }), mk({ pr: 11, cell, triageCls: 'land', idleHours: 10 })], new Map([[10, fact(10)], [11, fact(11)]]), POL, CLOSE);
    expect(rows.map(r => r.cls)).toEqual(['none', 'none']);
  });
  test('same patch-id → the older/less green one is dup-patch of the better one', () => {
    const rows = fleetTriageRows([mk({ pr: 20, idleHours: 60 }), mk({ pr: 21, idleHours: 50, green: true })], new Map([[20, fact(20, { patchId: 'same' })], [21, fact(21, { patchId: 'same' })]]), POL, CLOSE);
    expect(rows.find(r => r.pr === 20)).toMatchObject({ cls: 'dup-patch', dupOf: 21, protectedBy: [] });
    expect(rows.find(r => r.pr === 21)!.cls).toBe('none');
  });
  test('facts of an older head never count', () => {
    const rows = fleetTriageRows([mk({ pr: 30 })], new Map([[30, fact(30, { inMain: true, head: 'f'.repeat(40) })]]), POL, CLOSE);
    expect(rows[0]!.cls).not.toBe('in-main');
  });
  test('grey zone → judge · a fresh head, a moved live cell, a non-agent branch protect it', () => {
    const live = { id: 'X-1', status: 'yellow', movedHours: 3 };
    const rows = fleetTriageRows([
      mk({ pr: 40, triageCls: 'candidate' }), mk({ pr: 41, triageCls: 'land', idleHours: 20 }), mk({ pr: 42, triageCls: 'land', cell: live }),
      mk({ pr: 43, triageCls: 'land', headRef: 'feature/human' }), mk({ pr: 44, triageCls: 'land', idleHours: 30 }),
    ], new Map(), POL, CLOSE);
    const by = Object.fromEntries(rows.map(r => [r.pr, r]));
    expect(by[40]!.cls).toBe('judge'); expect(by[40]!.protectedBy).toEqual([]);
    expect(by[42]!.protectedBy.some(x => x.startsWith('cell X-1 moved'))).toBe(true);
    expect(by[43]!.protectedBy).toContain('non-agent branch');
    expect(by[44]!.cls).toBe('none'); // idle < judge_idle_hours
  });
});

describe('apply', () => {
  const item = (pr: number): JudgeItem => ({ pr, head: h(pr), title: '', branch: '', draft: true, idleHours: 100, cell: '', cellStatus: '', conflict: false, why: '' });
  const fx = (out: Record<string, string | null> = {}) => {
    const closed: number[] = []; const prompts: string[] = [];
    const e: FleetEffects = {
      close: n => { closed.push(n); return { ok: true }; },
      dispatch: (p) => { prompts.push(p); return { ok: true, missionId: `m${prompts.length}` }; },
      readOut: j => out[j.missionId] ?? null,
    };
    return { e, closed, prompts };
  };
  test('fact classes close · grey rows go out as judge batches · a verdict on the same head closes on the next run', () => {
    const rows = fleetTriageRows([mk({ pr: 1 }), mk({ pr: 2, triageCls: 'candidate' })], new Map([[1, fact(1, { inMain: true })]]), POL, CLOSE);
    const items = new Map([[2, item(2)]]);
    const a = fx();
    const r1 = applyFleet(rows, items, POL, a.e, { jobs: {}, judged: {} }, NOW, k => `/tmp/${k}.json`);
    expect(a.closed).toEqual([1]);
    expect(a.prompts.length).toBe(1);
    expect(a.prompts[0]).toContain('"pr":2');
    const [job] = Object.values(r1.book.jobs);
    const b = fx({ [job!.missionId]: 'done: [{"pr":2,"verdict":"close","reason":"obsolete"}]' });
    const r2 = applyFleet(rows.filter(r => r.pr !== 1), items, POL, b.e, r1.book, new Date(NOW.getTime() + 60_000), k => `/tmp/${k}.json`);
    expect(b.closed).toEqual([2]);
    expect(b.prompts.length).toBe(0); // judged on this head — not re-dispatched
    expect(Object.keys(r2.book.jobs).length).toBe(0);
  });
  test('a close verdict for a moved head or a now-protected PR is not applied', () => {
    const rows = fleetTriageRows([mk({ pr: 5, triageCls: 'candidate', head: 'e'.repeat(40) }), mk({ pr: 6, triageCls: 'candidate', queued: true })], new Map(), POL, CLOSE);
    const book = { jobs: { J: { missionId: 'm', out: '/x', at: NOW.toISOString(), prs: [{ pr: 5, head: h(5) }, { pr: 6, head: h(6) }] } }, judged: {} };
    const a = fx({ m: '[{"pr":5,"verdict":"close","reason":"x"},{"pr":6,"verdict":"close","reason":"y"}]' });
    const r = applyFleet(rows, new Map(), POL, a.e, book, NOW, k => k);
    expect(a.closed).toEqual([]);
    expect(r.acts.find(x => x.pr === 6)?.state).toBe('judged-keep');
  });
  test('verdict parsing tolerates prose around the array', () => {
    expect(parseJudgeVerdicts('ok\n[{"pr":3,"verdict":"rework","reason":"r"}] bye')).toEqual([{ pr: 3, verdict: 'rework', reason: 'r' }]);
    expect(parseJudgeVerdicts('nothing')).toEqual([]);
  });
});

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'fleet-triage-'));
  try {
    expect(await scene.run({ universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 30000);

test('completed cell alone cannot bypass keep; only an unprotected current head in main may close', async () => {
  const home = mkdtempSync(join(tmpdir(), 'triage-absorbed-'));
  try {
    const cell = { id: 'TEST-CELL', status: 'green', movedHours: null };
    const fleet = [1, 2, 3, 4].map(pr => mk({ pr, draft: false, cell, author: POL.agentAuthors[0]!, headRef: POL.agentBranchPrefixes[0] + pr }));
    const inputs: TriagePr[] = fleet.map(f => ({ ...f, green: null, held: f.pr === 4,
      headAt: { at: +NOW - 1000 * 3_600_000, source: 'commit' }, olderReceipt: false, redSteps: [], landRefusals: [], reviewFail: false }));
    const facts = new Map([[1, fact(1, { inMain: true })], [2, fact(2)], [3, fact(3, { inMain: true, head: h(9) })], [4, fact(4, { inMain: true })]]);
    const closed: number[] = [];
    const out = await runTriageShards({ inputs, fleet, facts, policy: livePrTriagePolicy()!, fleetPolicy: POL, now: NOW, home,
      effects: { ready: () => ({ ok: true }), close: n => { closed.push(n); return { ok: true }; },
        launchPregate: () => ({ ok: true }), alive: () => false, incidents: () => null }, jobs: {}, expired: () => false });
    expect(closed).toEqual([1]);
    expect(out.ledger.filter(r => r.pr === 2 || r.pr === 3).map(r => r.state)).toEqual(['kept', 'kept']);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('absorbed completed-cell close failure is recorded and can be retried', async () => {
  const home = mkdtempSync(join(tmpdir(), 'triage-absorbed-retry-'));
  const cell = { id: 'TEST-CELL', status: 'green', movedHours: null };
  const f = mk({ pr: 1, draft: false, cell, author: POL.agentAuthors[0]!, headRef: POL.agentBranchPrefixes[0] + 'retry' });
  const p: TriagePr = { ...f, green: null, held: false, headAt: { at: +NOW - 1000 * 3_600_000, source: 'commit' },
    olderReceipt: false, redSteps: [], landRefusals: [], reviewFail: false };
  const facts = new Map([[1, fact(1, { inMain: true })]]);
  let calls = 0;
  try {
    const run = () => runTriageShards({ inputs: [p], fleet: [f], facts, policy: livePrTriagePolicy()!, fleetPolicy: POL, now: NOW, home,
      effects: { ready: () => ({ ok: true }), close: () => ++calls === 1 ? { ok: false, why: 'close refused' } : { ok: true },
        launchPregate: () => ({ ok: true }), alive: () => false, incidents: () => null }, jobs: {}, expired: () => false });
    const first = await run();
    expect(first.ledger[0]).toMatchObject({ cls: 'absorbed-close', state: 'failed' });
    expect(first.ledger[0]?.why).toContain('close refused');
    const second = await run();
    expect(second.ledger[0]).toMatchObject({ cls: 'absorbed-close', state: 'closed' });
    expect(calls).toBe(2);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('landed cell siblings are classified before cleanup or action doors', async () => {
  const home = mkdtempSync(join(tmpdir(), 'triage-landed-unassessed-'));
  const cell = { id: 'TEST-CELL', status: 'green', movedHours: 0 };
  const fleet = [mk({ pr: 101, cell }), mk({ pr: 102, cell })];
  const inputs: TriagePr[] = fleet.map(f => ({ ...f, green: null, held: f.pr === 102,
    headAt: { at: +NOW - 100 * 3600000, source: 'commit' }, olderReceipt: false, redSteps: [], landRefusals: [], reviewFail: false }));
  const facts = new Map([[101, fact(101, { landed: 'cell TEST-CELL', landedBy: ['src/product.ts: Ship (#99)'], inMain: true })], [102, fact(102, { landed: 'cell TEST-CELL', landedBy: ['src/product.ts: Ship (#99)'], inMain: true })]]);
  const calls: string[] = [];
  try {
    const out = await runTriageShards({ inputs, fleet, facts, policy: livePrTriagePolicy()!, fleetPolicy: POL, now: NOW, home,
      cleanup: new Map([[101, { action: 'close', why: 'old cleanup' }], [102, { action: 'recover', why: 'old cleanup' }]]),
      recover: async () => { calls.push('recover'); return { fresh: true }; },
      effects: { ready: () => { calls.push('ready'); return { ok: true }; }, close: () => { calls.push('close'); return { ok: true }; },
        launchPregate: () => { calls.push('pregate'); return { ok: true }; }, alive: () => false, incidents: rows => { if (rows.length) calls.push('incident'); return null; } },
      jobs: {}, expired: () => false });
    expect(out.ledger.map(r => [r.pr, r.cls, r.state, r.why])).toEqual([
      [101, 'already-done', 'kept', 'Already done on main; landed #99 · src/product.ts'],
      [102, 'record-only', 'kept', 'Landed cell sibling recorded only: held PR; landed #99'],
    ]);
    expect(calls).toEqual([]);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('landed PR references protect sensitive siblings even when their own git facts are unavailable', async () => {
  const home = mkdtempSync(join(tmpdir(), 'triage-landed-protected-'));
  const cell = { id: 'TEST-CELL', status: 'green', movedHours: 0 };
  const fleet = [mk({ pr: 101, cell }), mk({ pr: 102, cell, title: 'permission change' })];
  const inputs: TriagePr[] = fleet.map(f => ({ ...f, green: null, held: false,
    headAt: null, olderReceipt: false, redSteps: [], landRefusals: [], reviewFail: false }));
  const facts = new Map([[101, fact(101, { landed: 'cell TEST-CELL', landedBy: ['src/product.ts: Ship (#99)'] })]]);
  const calls: string[] = [];
  try {
    const out = await runTriageShards({ inputs, fleet, facts, policy: livePrTriagePolicy()!, fleetPolicy: POL, now: NOW, home,
      cleanup: new Map([[102, { action: 'close', why: 'old cleanup' }]]),
      effects: { ready: () => { calls.push('ready'); return { ok: true }; }, close: () => { calls.push('close'); return { ok: true }; },
        launchPregate: () => { calls.push('pregate'); return { ok: true }; }, alive: () => false, incidents: rows => { if (rows.length) calls.push('incident'); return null; } },
      jobs: {}, expired: () => false });
    expect(out.ledger.find(r => r.pr === 102)).toMatchObject({ cls: 'record-only', state: 'kept', why: 'Landed cell sibling recorded only: protected PR; landed #99' });
    expect(calls).toEqual([]);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('stale sibling facts cannot attribute landed evidence to another PR', async () => {
  const home = mkdtempSync(join(tmpdir(), 'triage-stale-landed-'));
  const cell = { id: 'TEST-CELL', status: 'green', movedHours: 0 };
  const fleet = [mk({ pr: 101, cell }), mk({ pr: 102, cell, title: 'permission change' })];
  const inputs: TriagePr[] = fleet.map(f => ({ ...f, green: null, held: false,
    headAt: null, olderReceipt: false, redSteps: [], landRefusals: [], reviewFail: false }));
  const facts = new Map([[101, fact(101, { head: 'stale-head', landed: 'cell TEST-CELL', landedBy: ['src/product.ts: Ship (#99)'] })]]);
  try {
    const out = await runTriageShards({ inputs, fleet, facts, policy: livePrTriagePolicy()!, fleetPolicy: POL, now: NOW, home,
      effects: { ready: () => ({ ok: true }), close: () => ({ ok: true }), launchPregate: () => ({ ok: true }),
        alive: () => false, incidents: () => null }, jobs: {}, expired: () => false });
    expect(out.ledger.find(r => r.pr === 102)?.why).not.toContain('landed #99');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('a held PR remains recorded only when git facts are unavailable and cleanup is stale', async () => {
  const home = mkdtempSync(join(tmpdir(), 'triage-held-unreadable-'));
  const f = mk({ pr: 7 });
  const p: TriagePr = { ...f, green: null, held: true, headAt: null, redSteps: [], olderReceipt: false, landRefusals: [] };
  const calls: string[] = [];
  try {
    const out = await runTriageShards({ inputs: [p], fleet: [f], facts: new Map(), policy: livePrTriagePolicy()!, fleetPolicy: POL, now: NOW, home,
      cleanup: new Map([[7, { action: 'close', why: 'stale plan' }]]),
      effects: { ready: () => { calls.push('ready'); return { ok: true }; }, close: () => { calls.push('close'); return { ok: true }; },
        launchPregate: () => { calls.push('pregate'); return { ok: true }; }, alive: () => false, incidents: rows => { if (rows.length) calls.push('incident'); return null; } },
      jobs: {}, expired: () => false });
    expect(out.ledger.map(r => [r.pr, r.cls, r.state, r.why])).toEqual([[7, 'keep', 'kept', 'Keep label / hold']]);
    expect(calls).toEqual([]);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('a protected row cannot leak into the recovery door through an old cleanup plan', async () => {
  const home = mkdtempSync(join(tmpdir(), 'triage-recover-'));
  const f = mk({ pr: 1, personOnly: true });
  const p: TriagePr = { ...f, green: null, held: false, headAt: null, redSteps: [], olderReceipt: false, landRefusals: [] };
  let called = 0;
  try {
    const out = await runTriageShards({ inputs: [p], fleet: [f], facts: new Map(), policy: livePrTriagePolicy()!, fleetPolicy: POL, now: NOW, home,
      cleanup: new Map([[1, { action: 'recover', why: 'old plan' }]]), recover: async () => { called++; return { fresh: true }; },
      effects: { ready: () => ({ ok: false }), close: () => ({ ok: false }), launchPregate: () => ({ ok: false }), alive: () => false, incidents: () => null }, jobs: {}, expired: () => false });
    expect(called).toBe(0);
    expect(out.ledger[0]?.why).toBe('Person review required');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('a held PR cannot enter conflict repair through a stale lead verdict', async () => {
  const home = mkdtempSync(join(tmpdir(), 'triage-held-'));
  const f = mk({ pr: 1, author: POL.agentAuthors[0]!, headRef: POL.agentBranchPrefixes[0] + 'held' });
  const p: TriagePr = { ...f, cell: { id: 'TEST-CELL', status: 'yellow' }, green: null, held: true,
    reviewFail: false, headAt: { at: +NOW - 10 * 3_600_000, source: 'commit' },
    redSteps: ['merge-main'], olderReceipt: false, landRefusals: [] };
  let calls = 0;
  try {
    const doors = standingJobs(home, NOW, { door: () => { calls++; return { ok: false, stdout: '' }; } });
    const lead = new Map([[1, { verdict: { pr: 1, head: p.head, action: 'rebase-merge' as const, reason: 'stale verdict' } }]]);
    const out = await runTriageShards({ inputs: [p], fleet: [f], facts: new Map(), policy: livePrTriagePolicy()!, fleetPolicy: POL, now: NOW, home,
      lead, doors, effects: { ready: () => { calls++; return { ok: true }; }, close: () => { calls++; return { ok: true }; },
        launchPregate: () => { calls++; return { ok: true }; }, alive: () => false, incidents: () => null }, jobs: {}, expired: () => false });
    expect(calls).toBe(0);
    expect(out.ledger[0]?.cls).toBe('keep');
    expect(out.ledger[0]?.why).toBe('Land hold');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('cleanup requires matching current evidence and uses the newest activity for RED', () => {
  const fleet = mk({ pr: 1, author: POL.agentAuthors[0]!, headRef: POL.agentBranchPrefixes[0] + 'cleanup' });
  const old = Date.parse('2026-12-09T00:00:00Z');
  const p: TriagePr = { ...fleet, cell: null, title: 'Proof (TEST-CELL)', green: null, held: false,
    updatedAt: new Date(old).toISOString(), headAt: { at: old, source: 'commit' }, reviewFail: false,
    redAt: old, sameHeadRed: true, redSteps: ['tsc'], olderReceipt: false, landRefusals: [] };
  const policy = livePrTriagePolicy()!;
  const plan = (patch: Partial<TriagePr>, facts: Partial<FleetFacts> = {}) =>
    cleanupOf({ ...p, ...patch }, fleet, fact(1, facts), policy, POL, +NOW, 24)?.action;
  expect(plan({}, { conflict: true })).toBe('recover');
  expect(plan({ updatedAt: NOW.toISOString() })).toBeUndefined();
  expect(plan({ redAt: +NOW })).toBeUndefined();
  expect(plan({ sameHeadRed: false })).toBeUndefined();
  expect(plan({}, { head: h(2), landed: 'cell TEST-CELL' })).toBeUndefined();
  expect(plan({ held: true }, { landed: 'cell TEST-CELL' })).toBeUndefined();
  expect(plan({ reviewFail: null }, { conflict: true })).toBeUndefined();
  expect(plan({ body: 'Cell: DIFFERENT-CELL' }, { landed: 'cell TEST-CELL' })).toBe('recover');
  // TRIAGE-CLOSE-NEEDS-GIT-PROOF: same cell and shared files only → a live PR is not closed; git proof → closed
  expect(plan({ sameHeadRed: false }, { landed: 'cell TEST-CELL' })).toBeUndefined();
  expect(plan({ sameHeadRed: false }, { landed: 'scene fleet/TEST-SCENE' })).toBeUndefined();
  expect(plan({ sameHeadRed: false }, { landed: 'cell TEST-CELL', patchIdInMain: true })).toBe('close');
  expect(plan({ sameHeadRed: false }, { landed: 'cell TEST-CELL', inMain: true })).toBe('close');
  const sensitive = { ...fleet, personOnly: true, triageCls: 'keep' };
  expect(cleanupOf({ ...p, title: 'customer change (TEST-CELL)', sameHeadRed: false }, sensitive,
    fact(1, { landed: 'cell TEST-CELL', inMain: true }), policy, POL, +NOW, 24)).toBeUndefined();
});

test('cleanup respects a human keep on a fleet-labelled draft', () => {
  const fleet = mk({ pr: 1, headRef: 'fleet/implement-cleanup' });
  const p: TriagePr = { ...fleet, cell: { id: 'TEST-CELL', status: 'done' }, title: 'Proof (TEST-CELL)', green: null,
    held: false, headAt: { at: +NOW - 100 * 3_600_000, source: 'commit' }, reviewFail: false,
    redSteps: [], olderReceipt: false, landRefusals: [] };
  const policy = livePrTriagePolicy()!;
  const landed = fact(1, { landed: 'cell TEST-CELL', patchIdInMain: true });
  expect(cleanupOf({ ...p, labels: ['elanous:fleet'] }, fleet, landed, policy, POL, +NOW, 24)?.action).toBe('close');
  expect(cleanupOf({ ...p, labels: ['elanous:fleet', 'elanous:keep'] }, fleet, landed, policy, POL, +NOW, 24)).toBeUndefined();
});

test('runTriageShards bounds stalled recovery dispatches with jobTimeoutMs and records failed', async () => {
  const home = mkdtempSync(join(tmpdir(), 'triage-timeout-'));
  const f = mk({ pr: 1, author: POL.agentAuthors[0]!, headRef: POL.agentBranchPrefixes[0] + 'timeout' });
  const p: TriagePr = { ...f, green: null, held: false, headAt: null, redSteps: [], olderReceipt: false, landRefusals: [] };
  try {
    const out = await runTriageShards({
      inputs: [p], fleet: [f], facts: new Map(), policy: livePrTriagePolicy()!, fleetPolicy: POL, now: NOW, home,
      jobTimeoutMs: 25,
      cleanup: new Map([[1, { action: 'recover', why: 'stalled recovery' }]]),
      recover: () => new Promise(() => {}),
      effects: { ready: () => ({ ok: false }), close: () => ({ ok: false }), launchPregate: () => ({ ok: false }), alive: () => false, incidents: () => null },
      jobs: {}, expired: () => false,
    });
    expect(out.ledger[0]?.state).toBe('failed');
    expect(out.ledger[0]?.why).toContain('Recovery #1 timed out (limit 25ms)');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('a completed lead mission does not reserve a judge slot or mark its head pending', () => {
  const pr = 9;
  const rows = fleetTriageRows([mk({ pr, triageCls: 'candidate' })], new Map(), POL, CLOSE);
  const batch = [{ pr, head: h(pr), cause: 'conflict' }];
  const job = { missionId: 'lead', out: '/x', at: NOW.toISOString(), prs: batch, triage: batch,
    leadVerdicts: [{ pr, head: h(pr), action: 'repair' as const, reason: 'checked' }] };
  const prompts: string[] = [];
  const effects: FleetEffects = { close: () => ({ ok: true }), dispatch: prompt => { prompts.push(prompt); return { ok: true, missionId: 'judge' }; }, readOut: () => null };
  const r = applyFleet(rows, new Map([[pr, { pr, head: h(pr), title: '', branch: '', draft: true, idleHours: 100, cell: '', cellStatus: '', conflict: false, why: '' }]]), POL, effects, { jobs: { lead: job }, judged: {} }, NOW, k => k);
  expect(prompts).toHaveLength(1);
  expect(r.acts[0]?.state).toBe('dispatched');
});

test('input budget is measured from this read, even when the process has been alive longer', () => {
  const root = mkdtempSync(join(tmpdir(), 'triage-budget-'));
  try {
    let clock = 900_000;
    const spent = elapsedBudget(100, () => clock);
    const answers = new TriageAnswers(join(root, 'answers.json'), { rules: 'test', now: 1, maxAgeHours: 1, spent, acts: true });
    expect(answers.of(1, 'review', 'head', () => 'one')).toBe('one');
    clock += 99;
    expect(answers.of(2, 'review', 'head', () => 'two')).toBe('two');
    clock += 2;
    expect(() => answers.of(3, 'review', 'head', () => 'three')).toThrow(TriageUnanswered);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('runTriageShards bounds stalled repair dispatches with jobTimeoutMs and records failed', async () => {
  const home = mkdtempSync(join(tmpdir(), 'triage-repair-timeout-'));
  const head = '1'.repeat(40);
  const f = mk({ pr: 1, head, author: POL.agentAuthors[0]!, headRef: POL.agentBranchPrefixes[0] + 'repair-timeout' });
  try {
    const doors = standingJobs(home, NOW, {
      door: () => new Promise(() => {}),
    });
    const p: TriagePr = {
      ...f,
      cell: { id: 'TEST-CELL', status: 'in_progress' },
      green: null,
      held: false,
      headAt: { at: +NOW - 10 * 3_600_000, source: 'commit' },
      reviewFail: false,
      sameHeadRed: true,
      redSteps: [doors.policy.signals.repairRedSteps[0]!],
      olderReceipt: false,
      landRefusals: [],
    };
    const out = await runTriageShards({
      inputs: [p],
      fleet: [f],
      facts: new Map(),
      policy: livePrTriagePolicy()!,
      fleetPolicy: POL,
      now: NOW,
      home,
      jobTimeoutMs: 25,
      doors,
      effects: { ready: () => ({ ok: false }), close: () => ({ ok: false }), launchPregate: () => ({ ok: false }), alive: () => false, incidents: () => null },
      jobs: {},
      expired: () => false,
    });
    expect(out.ledger[0]?.state).toBe('failed');
    expect(out.ledger[0]?.why).toContain('Repair #1 timed out (limit 25ms)');
  } finally { rmSync(home, { recursive: true, force: true }); }
});
