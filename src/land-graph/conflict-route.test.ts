// LAND-AUTOFIX-ON-MERGE-CONFLICT — a same-head PREGATE-RED stopped at merge-main goes to the conflict autofix (finisher refresh ·
// repair lane), a ledger-only conflict settles by policy and is pushed plain, a real code conflict becomes one LAND-REPAIR cell
// with its file list, an old PR with many conflicting files becomes one close-proposal card. No shadow mode: the scenes run
// tickLand live (fake GitHub) and the repair lane on real temp git. Expectations are literals.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { livePrAgingPolicy } from '../kit/pr-aging/index.js';
import { GitWorld } from '../kit/smart-merge/fixture.js';
import { appendRepairRow, loadRepairPolicy, repairPr, type RepairPolicy } from '../kit/smart-merge/repair-lane.js';
import { conflictFilesOf, loadConflictRoutePolicy, parseConflictRoutePolicy, routeConflict, type ConflictRoutePolicy } from './conflict-route.js';
import { finishKindFor } from './finisher.js';
import { decide, readLedger, tickLand, type Facts, type LandDeps, type PrInfo, type Receipt } from './land-graph.js';
import type { RepairCellPolicy } from './repair-cell.js';
import { simWorldScenarios } from '../ux-sim/sim-world/supervisors/GOAL-ORPHAN-AUTHOR-SEMANTIC-CONFLICT-ROUTE-PROOF.js';

const dirs: string[] = [];
const tmp = (p: string) => { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d; };
let worlds: GitWorld[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); for (const w of worlds) w.dispose(); worlds = []; });

const ORG = join(mkdtempSync(join(tmpdir(), 'cr-org-')), 'federation.yaml');
writeFileSync(ORG, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
const hx = (n: number, c = 'a') => `${String(n).padStart(6, '0')}${c.repeat(34)}`;
const NOW = Date.parse('2026-12-05T00:00:00Z');
const mk = (n: number, o: Partial<PrInfo> = {}): PrInfo => ({ number: n, head: hx(n), base: 'main', draft: false, state: 'OPEN', title: `pr ${n}`, author: 'TC', files: [`src/f${n}.ts`], headRef: `b${n}`, createdAt: '2026-12-04T05:00:00Z', ...o });
// 출처: the 12-05 08:1x RED receipt shape (PREGATE-RED/42757-52223785df98-gcp3: steps end at merge-main exit 1 · no focused step)
const mergeMainRed = (pr: number, head: string): Receipt => ({ dir: `/r/${pr}-${head.slice(0, 12)}-gcp3`, head, host: 'gcp3', focused: [`src/f${pr}.test.ts`], rawDir: '', focusedExit: null,
  red: { failed: [{ name: 'merge-main', exit: 1 }], failure: 'MAIN_MERGE_CONFLICT (main 위 재적층 필요 — cherry-pick 재배치 후 재실행)' } });
const CELLS: RepairCellPolicy = { perTickMax: 5, cell: { idPrefix: 'LAND-REPAIR-', priority: 'P0', dispatchKind: 'code', owner: 'OP' },
  classes: { 'merge-conflict': 'merge origin/main by hand, resolve, push', 'pregate-red': 'fix the red' } };
const ROUTE: ConflictRoutePolicy = { closeProposal: { prAgeDays: 7, conflictFilesMin: 2 } };

describe('policy · pure helpers', () => {
  test('the repo policy loads: 7 days · 2 files', () => {
    expect(loadConflictRoutePolicy()).toEqual({ orphanAuthor: { inactiveHours: 24 }, closeProposal: { prAgeDays: 7, conflictFilesMin: 2 } });
    expect(() => parseConflictRoutePolicy('version: 1\nclose_proposal:\n  pr_age_days: 0\n  conflict_files_min: 2\n')).toThrow('pr_age_days');
    expect(() => parseConflictRoutePolicy('version: 1\n')).toThrow('close_proposal');
  });
  test('conflictFilesOf reads both repair-lane shapes (12-05 rows) · anything else → []', () => {
    expect(conflictFilesOf('369 behind main · normal · own-file hunks left: src/task-orchestrator/priority.ts, src/tui/core/queue.ts')).toEqual(['src/task-orchestrator/priority.ts', 'src/tui/core/queue.ts']);
    expect(conflictFilesOf('301 behind main · normal · own-file hunks left: src/cli/release-cli.ts · hand-wt has uncommitted changes on f — left untouched')).toEqual(['src/cli/release-cli.ts']);
    expect(conflictFilesOf('triage class c · needs-finisher: structured conflict — 2 file(s) the ladder (rerere → structural → LLM) could not resolve:\n  src/a.ts · 1 hunk(s)\n    @@ line 3\n    < x\n    > y\n  src/b.ts · not a text conflict (binary / delete-modify)'))
      .toEqual(['src/a.ts', 'src/b.ts']);
    expect(conflictFilesOf('focused RED')).toEqual([]);
  });
  test('routeConflict: old PR ⊕ ≥ 2 files → close card · young or 1 file or no createdAt → repair cell', () => {
    const two = ['src/a.ts', 'src/b.ts'];
    expect(routeConflict({ files: two, createdAt: '2026-11-12T00:00:00Z', nowMs: NOW }, ROUTE)).toEqual({ kind: 'close-proposal', files: two, ageDays: 23, why: 'PR 23d old ≥ 7d · 2 conflicting file(s) ≥ 2 after the main merge: src/a.ts, src/b.ts' });
    expect(routeConflict({ files: two, createdAt: '2026-12-01T00:00:00Z', nowMs: NOW }, ROUTE).kind).toBe('repair-cell');
    expect(routeConflict({ files: ['src/a.ts'], createdAt: '2026-11-12T00:00:00Z', nowMs: NOW }, ROUTE)).toEqual({ kind: 'repair-cell', files: ['src/a.ts'], why: '1 conflicting file(s) after the main merge: src/a.ts' });
    expect(routeConflict({ files: two, nowMs: NOW }, ROUTE).kind).toBe('repair-cell');
    expect(routeConflict({ files: two, createdAt: '2026-11-12T00:00:00Z', nowMs: NOW }, null).kind).toBe('repair-cell');
  });
});

describe('① a same-head RED stopped at merge-main is a conflict for the autofix lane, not «no receipt»', () => {
  test('decide → refuse merge-conflict · finisher kind refresh (smart-merge) · cross-repo → none', () => {
    const pr = mk(42757);
    const f: Facts = { pr, receipt: mergeMainRed(42757, pr.head), olderReceiptHead: null, focused: null, hold: null, security: [], landedBefore: false, org: { path: ORG } };
    const d = decide(f);
    expect([d.action, d.cls, d.why]).toEqual(['refuse', 'merge-conflict', 'pregate merge-main conflict (refresh needed)']);
    expect(finishKindFor(d.cls, { redSteps: ['merge-main'] })).toBe('refresh');
    expect(finishKindFor(d.cls, { redSteps: ['merge-main'], crossRepo: true })).toBeNull();
  });
});

// 출처: scene literals (independent of policy.yaml) — bun.lock is the generated file main's copy wins on
const LANE: RepairPolicy = { refusalsMin: 2, refusalsMinByClass: {}, windowH: 2, staleBehind: 300, perTickMax: 3, maxFailures: 3, takeMain: ['bun.lock'], mainDeletionWins: [], mainWinsKeys: {}, generators: [], fix: [], reworkOwnerFallback: 'DSP', parallel: 2, focusedRoute: 'test-run', landWaitAlarmPerCap: 3 };
const lane = (w: GitWorld, head: string) => repairPr({ repo: w.land, pr: 501, head, branch: 'f', lockDir: w.lockDir }, LANE, { exec: () => ({ ok: true, out: '' }), focused: () => ({ ok: true, why: '' }) }, true);

describe('② the repair lane on real git: ledger-only conflict settles · code conflict → rework with its files', () => {
  test('bun.lock conflict only → main\'s copy · repaired and pushed plain (the PR head is an ancestor)', () => {
    const w = new GitWorld({ 'README.md': 'hello\n', 'bun.lock': 'lock v0\n', 'src/own/f.ts': 'export const f = 0;\n' });
    worlds.push(w);
    const head = w.onBranch('f', { 'bun.lock': 'lock pr\n', 'src/own/f.ts': 'export const f = 1;\n' }, 'pr: own change', 'main');
    w.onMain({ 'bun.lock': 'lock pr\nlock main\n' });
    const o = lane(w, head);
    expect(o.result, o.why).toBe('repaired');
    expect(o.resolved).toEqual(['bun.lock:repair-take-main']);
    expect(o.newHead).toBe(w.remoteHead('f'));
    expect(w.landRun(['merge-base', '--is-ancestor', head, o.newHead!]).status).toBe(0);
    expect(w.landRun(['show', `${o.newHead}:bun.lock`]).stdout).toBe('lock pr\nlock main\n');
  });
  test('the guard refuses a lockfile resolution that would discard the PR hunk', () => {
    const w = new GitWorld({ 'bun.lock': 'lock v0\n', 'src/own/f.ts': 'export const f = 0;\n' });
    worlds.push(w);
    const head = w.onBranch('f', { 'bun.lock': 'lock pr\n', 'src/own/f.ts': 'export const f = 1;\n' }, 'pr', 'main');
    w.onMain({ 'bun.lock': 'lock main\n' });
    const o = lane(w, head);
    expect([o.result, o.why]).toEqual(['failed', 'REFUSE own-hunk-lost: bun.lock:1 — nothing pushed']);
    expect(w.remoteHead('f')).toBe(head);
  });
  test('the same line of an own code file changed on both sides → rework · conflictFilesOf names that file · nothing pushed', () => {
    const w = new GitWorld({ 'README.md': 'hello\n', 'src/own/f.ts': 'export const f = 0;\n' });
    worlds.push(w);
    const head = w.onBranch('f', { 'src/own/f.ts': 'export const f = 1;\n' }, 'pr: own change', 'main');
    w.onMain({ 'src/own/f.ts': 'export const f = 2;\n' });
    const o = lane(w, head);
    expect(o.result).toBe('rework');
    expect(conflictFilesOf(o.why)).toEqual(['src/own/f.ts']);
    expect(w.remoteHead('f')).toBe(head);
  });
});

/** One live land world: PRs · same-head merge-main RED receipts · repair lane rows · a repair-cell board · the mail sent. */
function world(prs: PrInfo[]) {
  const stateRoot = tmp('cr-world-');
  const cells: Array<{ id: string; body: string }> = []; const mail: Array<{ to: string; body: string }> = []; const refreshed: number[] = [];
  const d: LandDeps = {
    now: () => new Date(NOW), stateRoot, mode: 'live', slots: 1, org: { path: ORG }, conflictRoute: ROUTE,
    listPrs: async () => prs.map(p => ({ ...p })), prNow: async n => ({ ...prs.find(p => p.number === n)! }),
    receipt: (n, h) => mergeMainRed(n, h), olderReceiptHead: () => null,
    focused: () => 'unreadable', security: () => [],
    land: async () => { throw new Error('nothing lands in this scene'); },
    post: (to, body) => { mail.push({ to, body }); }, record: () => {},
    smartMerge: { mergedHeads: () => [], mergedBaseHead: () => null },
    finisher: { launchPregate: () => ({ ok: false, why: 'not in this scene' }), alive: () => false, readLog: () => null, refresh: pr => { refreshed.push(pr.number); return { result: 'merged', newHead: hx(pr.number, 'b') }; } },
    repairCell: { policy: () => CELLS, board: () => ({ version: '0.4.5', ids: new Set(cells.map(c => c.id)) }), add: (_v, input) => { cells.push({ id: input.id, body: input.body ?? '' }); } },
  };
  return { d, stateRoot, cells, mail, refreshed, tick: () => tickLand(d), ledger: () => readLedger(stateRoot) };
}

describe('③ land graph (live): a rework head is merge-conflict — repair cell or close card · one ledger row each', () => {
  test('young PR · 2 code files → skip merge-conflict · LAND-REPAIR cell names the files · status row · no close card', async () => {
    const p = mk(41743, { createdAt: '2026-12-02T00:00:00Z' });
    const w = world([p]);
    appendRepairRow(w.stateRoot, { at: '2026-12-04T23:00:00Z', pr: 41743, head: p.head, result: 'rework', engineHash: loadRepairPolicy()!.engineHash!, why: '369 behind main · normal · own-file hunks left: src/task-orchestrator/priority.ts, src/tui/core/queue.ts' });
    const r = await w.tick();
    const dec = r.decisions.find(x => x.pr === 41743)!;
    expect([dec.action, dec.cls, dec.next?.action]).toEqual(['skip', 'merge-conflict', 'rework the semantic conflict (repair lane case · LAND-REPAIR cell)']);
    expect(dec.why).toBe('repair lane: semantic conflict — the author reworks (369 behind main · normal · own-file hunks left: src/task-orchestrator/priority.ts, src/tui/core/queue.ts) · 2 conflicting file(s) after the main merge: src/task-orchestrator/priority.ts, src/tui/core/queue.ts');
    expect(w.cells.map(c => c.id)).toEqual(['LAND-REPAIR-41743']);
    expect(w.cells[0]!.body).toContain('refusal: merge-conflict — repair lane: semantic conflict');
    expect(w.cells[0]!.body).toContain('2 conflicting file(s) after the main merge: src/task-orchestrator/priority.ts, src/tui/core/queue.ts');
    expect(w.ledger().filter(x => x.event === 'decision').map(x => `${x.action} ${x.cls}`)).toEqual(['skip merge-conflict']);
    expect(w.mail.filter(m => m.body.includes('닫기 제안'))).toEqual([]);
    await w.tick(); // unchanged → no second row · the cell is already on the board
    expect(w.ledger().filter(x => x.event === 'decision').length).toBe(1);
    expect(w.cells.length).toBe(1);
  });

  test('23-day-old PR · 3 code files → one close-proposal card (author ⊕ landing owner) · aging row · no repair cell · once', async () => {
    const p = mk(40974, { createdAt: '2026-11-12T00:00:00Z', author: 'MK' });
    const w = world([p]);
    appendRepairRow(w.stateRoot, { at: '2026-12-04T23:00:00Z', pr: 40974, head: p.head, result: 'rework', engineHash: loadRepairPolicy()!.engineHash!, why: '823 behind main · normal · own-file hunks left: scripts/train/legacy/train-manager.py, src/loops/orchestrator/resync-shadow.ts, src/self-implement/l8-merge-queue.ts' });
    const r = await w.tick();
    const dec = r.decisions.find(x => x.pr === 40974)!;
    expect([dec.action, dec.cls, dec.next?.owner, dec.next?.action]).toEqual(['skip', 'merge-conflict', 'TC', 'close proposal (old PR · code conflicts)']);
    expect(w.cells).toEqual([]);
    const cards = w.mail.filter(m => m.body.includes('닫기 제안'));
    expect(cards.map(m => m.to)).toEqual(['MK', 'TC']);
    expect(cards[0]!.body).toBe(`[착지 집사 · 충돌 · 닫기 제안] #40974 «pr 40974» @${p.head.slice(0, 12)} — PR 23d old ≥ 7d · 3 conflicting file(s) ≥ 2 after the main merge: scripts/train/legacy/train-manager.py, src/loops/orchestrator/resync-shadow.ts, src/self-implement/l8-merge-queue.ts. 코드는 닫지 않는다: 트리아지가 닫는다(gh pr close 40974) · 살릴 거면 작성자가 git fetch && git merge origin/main → 충돌 해결 → push → pregate`);
    expect(w.ledger().filter(x => x.event === 'aging').map(x => `${x.pr} ${x.stage}`)).toEqual(['40974 close-proposal']);
    await w.tick();
    expect(w.mail.filter(m => m.body.includes('닫기 제안')).length).toBe(2);
    expect(w.ledger().filter(x => x.event === 'aging').length).toBe(1);
  });

  test('a head with no repair row yet stays on the RED path: refuse merge-conflict · the finisher refresh (smart-merge) runs it (no cell, no card)', async () => {
    const p = mk(42757);
    const w = world([p]);
    const r = await w.tick();
    const dec = r.decisions.find(x => x.pr === 42757)!;
    expect([dec.action, dec.cls, dec.next?.owner, dec.next?.action]).toEqual(['refuse', 'merge-conflict', 'land-graph', 'finisher refresh']);
    expect(w.refreshed).toEqual([42757]);
    expect(w.cells).toEqual([]);
    expect(w.mail.filter(m => m.body.includes('닫기 제안'))).toEqual([]);
  });
});

test('orphaned semantic conflict must be promoted instead of proposed for closing', () => {
  const result = routeConflict({ files: ['src/a.ts', 'src/b.ts'], createdAt: '2026-11-12T00:00:00Z', nowMs: NOW,
    orphan: { lastPushAt: '2026-12-01T00:00:00Z', lease: 'absent' } },
    { ...ROUTE, orphanAuthor: { inactiveHours: 24 } });
  expect(result.kind).toBe('rebuild-goal');
  for (const orphan of [{ lastPushAt: 'invalid', lease: 'absent' }, { lastPushAt: '2026-12-01T00:00:00Z', lease: 'active' }] as const) {
    expect(routeConflict({ files: ['src/a.ts'], nowMs: NOW, orphan }, { ...ROUTE, orphanAuthor: { inactiveHours: 24 } }).kind).toBe('repair-cell');
  }
});

test('live tick promotes an inactive orphan once and respects current writer leases and recent activity', async () => {
  const old = { createdAt: '2026-11-12T00:00:00Z', updatedAt: '2026-12-04T00:00:00Z', author: 'MK' };
  const prs = [mk(48145, old), mk(48146, { ...old, author: 'UX' }),
    mk(48147, { ...old, updatedAt: '2026-12-04T00:00:01Z' }), mk(48148, old)];
  const w = world(prs);
  w.d.conflictRoute = loadConflictRoutePolicy();
  w.d.prAging = livePrAgingPolicy();
  w.d.headTimes = heads => new Map(heads.map(h => [h, Date.parse(old.createdAt)]));
  w.d.redSteps = () => ['merge-main'];
  mkdirSync(join(w.stateRoot, 'nexus'), { recursive: true });
  const lease = { version: '0.4.20', startedAt: '2026-12-04T23:59:59Z', endedAt: null, lastReceiptAt: null };
  writeFileSync(join(w.stateRoot, 'nexus', 'cell-writer-leases.jsonl'), [
    JSON.stringify({ ...lease, seat: 'UX', cell: 'FEATURE' }),
    JSON.stringify({ ...lease, seat: 'OP', cell: 'LAND-REPAIR-48148' }),
  ].join('\n'));
  for (const pr of prs) appendRepairRow(w.stateRoot, { at: '2026-12-04T23:00:00Z', pr: pr.number, head: pr.head,
    engineHash: loadRepairPolicy()!.engineHash!, result: 'rework', why: 'own-file hunks left: src/a.ts, src/b.ts' });
  await w.tick();
  for (const [i, pr] of prs.entries()) prs[i] = { ...pr, draft: true };
  const second = await w.tick();
  expect(second.aging?.some(a => a.pr === 48146 && a.stage === 'close-proposal')).toBe(true);
  expect(w.mail.filter(m => m.body.includes('닫기 제안] #48145 '))).toEqual([]);
  expect(w.cells.map(c => c.id)).toEqual(['LAND-REPAIR-48145']);
  expect(w.cells[0]!.body).toContain('Rebuild on main and preserve both changes: src/a.ts, src/b.ts');
  expect(w.cells[0]!.body).not.toContain('the author is the only repairer');
  expect(w.cells[0]!.body).toContain('next: Rebuild on main');
  expect(w.cells[0]!.body).not.toContain('next: check out');
  expect(w.ledger().filter(x => x.pr === 48145 && x.event === 'aging')).toEqual([]);
  expect(w.ledger().filter(x => x.pr === 48145 && x.event === 'decision').map(x => x.next?.owner)).toEqual(['TC']);
});

test('live tick upgrades the existing author cell once at the inactivity boundary', async () => {
  const scene = simWorldScenarios[0]!;
  const universeRoot = mkdtempSync(join(process.cwd(), '.orphan-board-'));
  dirs.push(universeRoot);
  expect(await scene.run({
    universeRoot, world: 'supervisors', scenarioId: scene.id, seed: 1, engine: 'graph',
    recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('unexpected device'); },
  } as unknown as Parameters<typeof scene.run>[0])).toEqual({ ok: true });
});
