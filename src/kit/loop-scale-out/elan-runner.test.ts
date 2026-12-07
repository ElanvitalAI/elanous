// ELAN-CAPSULE-TASK — sim ⊕ edge scenes for the capsule → task Elan runner (expected values are independent literals). No shadow mode.
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CapsuleDoorInvocation, CapsuleDoorOutcome, CapsuleDoorRunner } from './capsule-executor.js';
import type { LeasedCapsule } from './index.js';
import { capsuleElanGoal, elanCapsuleRunner, liveElanCapsulePorts, placedInvocation, pregateEvidence, reviewEvidence, type CapsuleElanStart, type ElanCapsulePorts } from './elan-runner.js';
import { lintAgentDir } from '../../loop-agent/v3/agent-yaml.js';
import { capsuleHealth } from '../pipeline/index.js';

const HEAD = 'abcdef0123456789abcdef0123456789abcdef01';
const T0 = 1_765_000_000_000; // a fixed clock (ms)
const lease = (kind: 'judge-candidate' | 'e4-run' | 'security-review', pr?: number): LeasedCapsule => ({
  capsuleId: 'judge-butler-cap-7', workerId: 'w', paneId: 'p', shardKey: `PR#${pr ?? 0}@abcdef012345`, generation: 1, host: 'minim5',
  item: { id: 'i', kind, cell: 'CELL-A', head: HEAD, ...(pr ? { pr } : {}), enqueuedAtMs: T0, estDurationMs: 1, estCostUsd: 0 },
  startedAtMs: T0, leaseExpiresAtMs: T0 + 120_000,
});
const pregateInv: CapsuleDoorInvocation = { door: 'land-graph-pregate', host: 'minim5', workKind: 'judge-candidate', command: '/rt/pregate', args: ['42', '--light', '--host', 'minim5'] };
const reviewInv: CapsuleDoorInvocation = { door: 'self-review-remote', host: 'minim5', workKind: 'security-review', command: 'eln', args: ['self', 'review', '42', '--json'] };
const SPEC = { template: 'scale-capsule-task', kinds: ['judge-candidate', 'e4-run', 'security-review'] };

function world() {
  const root = mkdtempSync(join(tmpdir(), 'elan-capsule-'));
  const dirs = { green: join(root, 'PREGATE-GREEN'), red: join(root, 'PREGATE-RED'), reviews: join(root, 'review-results') };
  for (const d of Object.values(dirs)) mkdirSync(d, { recursive: true });
  const plainRuns: string[] = []; const starts: Array<{ template: string; goal: string; owner: string }> = []; const stops: string[] = [];
  const inner: CapsuleDoorRunner = { run: async ({ invocation }) => { plainRuns.push(invocation.args.join(' ')); return { ok: false, exitCode: 1, summary: 'plain door ran', reason: 'exit-1' }; } };
  let onRun: () => void = () => {};
  let startResult: (() => CapsuleElanStart) | null = null;
  let doneImpl: () => Promise<{ id: string; verdict: 'done' | 'failed'; reason: string }> = async () => { onRun(); return { id: 'elan-1', verdict: 'done', reason: 'ok' }; };
  const ports: ElanCapsulePorts = {
    async start(template, req) {
      starts.push({ template, goal: req.goal, owner: req.owner });
      if (startResult) return startResult();
      return { handle: { id: 'elan-1', done: doneImpl(), stop: (r) => { stops.push(r); } }, close: () => {} };
    },
    evidence: (l, inv, since) => inv.door === 'self-review-remote' ? reviewEvidence(dirs.reviews, l.item.pr!, l.item.head, since) : pregateEvidence(dirs, l.item.pr!, l.item.head, since),
    now: () => T0,
  };
  return { root, dirs, inner, ports, plainRuns, starts, stops,
    set onRun(f: () => void) { onRun = f; }, set startResult(f: (() => CapsuleElanStart) | null) { startResult = f; }, set done(f: typeof doneImpl) { doneImpl = f; } };
}
const at = (p: string, ms: number): void => { const s = ms / 1000; utimesSync(p, s, s); };
const run = (w: ReturnType<typeof world>, l: LeasedCapsule, inv: CapsuleDoorInvocation, signal = new AbortController().signal): Promise<CapsuleDoorOutcome> =>
  elanCapsuleRunner(w.inner, SPEC, w.ports).run({ lease: l, invocation: inv, signal });

describe('capsule → task Elan', () => {
  test('a PR pregate capsule starts ONE task Elan whose goal is the door command · GREEN same-head receipt = ok', async () => {
    const w = world();
    w.onRun = () => { const p = join(w.dirs.green, '42-abcdef012345-minim5'); mkdirSync(p); at(p, T0 + 5_000); };
    const o = await run(w, lease('judge-candidate', 42), pregateInv);
    expect(w.starts.map(s => [s.template, s.owner])).toEqual([['scale-capsule-task', 'capsule:judge-butler-cap-7']]);
    expect(w.starts[0]!.goal.endsWith('verbatim: /rt/pregate 42 --light --host minim5')).toBe(true);
    expect(w.plainRuns).toEqual([]);
    expect(o).toEqual({ ok: true, exitCode: 0, summary: `elan elan-1 done · pregate GREEN ${join(w.dirs.green, '42-abcdef012345-minim5')}`, receiptPath: join(w.dirs.green, '42-abcdef012345-minim5'), verdict: 'green' });
  });

  test('a RED same-head receipt is a red verdict (a real result, not a crash)', async () => {
    const w = world();
    w.onRun = () => { const p = join(w.dirs.red, '42-abcdef012345-minim5-135600'); mkdirSync(p); at(p, T0 + 5_000); };
    const o = await run(w, lease('e4-run', 42), pregateInv);
    expect([o.ok, o.verdict, o.reason]).toEqual([false, 'red', 'pregate-red']);
  });

  test('a receipt older than the capsule start is not this capsule\'s evidence', async () => {
    const w = world();
    const p = join(w.dirs.green, '42-abcdef012345-minim5'); mkdirSync(p); at(p, T0 - 60_000);
    const o = await run(w, lease('judge-candidate', 42), pregateInv);
    expect([o.ok, o.reason]).toEqual([false, 'elan-no-evidence']);
    expect(o.summary).toBe('elan elan-1 done (ok) · no same-head evidence');
  });

  test('review: a same-head result file = ok with its verdict · a result for another head = stale-head (never signed)', async () => {
    const w = world();
    w.onRun = () => { const p = join(w.dirs.reviews, 'pr-42-abcdef012345.json'); writeFileSync(p, JSON.stringify({ reviewed: true, pr: 42, headCommit: HEAD, verdict: 'pass' })); at(p, T0 + 1_000); };
    const ok = await run(w, lease('security-review', 42), reviewInv);
    expect([ok.ok, ok.verdict]).toEqual([true, 'pass']);
    const w2 = world();
    w2.onRun = () => { const p = join(w2.dirs.reviews, 'pr-42-abcdef012345.json'); writeFileSync(p, JSON.stringify({ reviewed: true, pr: 42, headCommit: '0000000000000000', verdict: 'pass' })); at(p, T0 + 1_000); };
    const stale = await run(w2, lease('security-review', 42), reviewInv);
    expect([stale.ok, stale.reason]).toEqual([false, 'stale-head']);
  });

  test('the Elan dies (its handle throws) → a failed capsule (the executor backs off / parks / reaps it)', async () => {
    const w = world();
    w.done = async () => { throw new Error('organ process exited 137'); };
    const o = await run(w, lease('judge-candidate', 42), pregateInv);
    expect(o).toEqual({ ok: false, exitCode: 1, summary: 'elan elan-1 died: organ process exited 137', reason: 'elan-died' });
  });

  test('the lease is lost (spot preempted · expired) → the Elan is stopped and the capsule reports aborted', async () => {
    const w = world(); const ac = new AbortController();
    let release: (v: { id: string; verdict: 'done' | 'failed'; reason: string }) => void = () => {};
    w.done = () => new Promise(r => { release = r; });
    const p = run(w, lease('judge-candidate', 42), pregateInv, ac.signal);
    await Promise.resolve(); await Promise.resolve();
    ac.abort(); release({ id: 'elan-1', verdict: 'failed', reason: 'stopped' });
    const o = await p;
    expect(w.stops).toEqual(['capsule judge-butler-cap-7 aborted (lease lost · preempted · expired)']);
    expect([o.ok, o.reason]).toEqual([false, 'aborted']);
  });

  test('the Elan cannot start (brain quota · busy · template) → the plain door runs this lease and says why', async () => {
    const w = world();
    w.startResult = () => ({ refused: 'refused — every brain step blocked (quota)', busy: true });
    const o = await run(w, lease('judge-candidate', 42), pregateInv);
    expect(w.plainRuns).toEqual(['42 --light --host minim5']);
    expect(o.summary).toBe('elan start refused (refused — every brain step blocked (quota)) → plain door · plain door ran');
  });

  test('a PR-less E4 cell run and an undeclared kind stay on the plain door (nothing to prove from a same-head file)', async () => {
    const w = world();
    const cellInv: CapsuleDoorInvocation = { door: 'land-graph-pregate', host: 'minim5', workKind: 'e4-run', command: 'eln', args: ['release', 'checklist', 'evidence', 'run', 'CELL-A', '--host', 'minim5'] };
    await run(w, lease('e4-run'), cellInv);
    await elanCapsuleRunner(w.inner, { template: 'scale-capsule-task', kinds: ['security-review'] }, w.ports).run({ lease: lease('judge-candidate', 42), invocation: pregateInv, signal: new AbortController().signal });
    expect(w.starts).toEqual([]);
    expect(w.plainRuns.length).toBe(2);
  });

  test('placement comes from the guardian placement port only — its host replaces --host · null keeps the lease host', () => {
    expect(placedInvocation(pregateInv, 'msb1').args).toEqual(['42', '--light', '--host', 'msb1']);
    expect(placedInvocation(pregateInv, null)).toBe(pregateInv);
    expect(capsuleElanGoal(lease('security-review', 42), reviewInv)).toContain('review PR 42 at head abcdef012345');
  });
});

describe('Terra #43005 r1 edges', () => {
  test('the lease is lost while the Elan is starting → it is stopped at once', async () => {
    const w = world(); const ac = new AbortController(); ac.abort();
    const o = await run(w, lease('judge-candidate', 42), pregateInv, ac.signal);
    expect(w.stops).toEqual(['capsule judge-butler-cap-7 aborted (lease lost · preempted · expired)']);
    expect([o.ok, o.reason]).toEqual([false, 'aborted']);
  });

  test('a failed Elan is a failed capsule even when a GREEN same-head receipt exists', async () => {
    const w = world();
    w.done = async () => { const p = join(w.dirs.green, '42-abcdef012345-msb1'); mkdirSync(p); at(p, T0 + 5_000); return { id: 'elan-1', verdict: 'failed', reason: 'self-destruct' }; };
    const o = await run(w, lease('judge-candidate', 42), pregateInv);
    expect(o).toEqual({ ok: false, exitCode: 1, summary: 'elan elan-1 failed (self-destruct)', reason: 'elan-failed' });
  });

  test('a review result written for another head (the PR moved) = stale-head', async () => {
    const w = world();
    w.onRun = () => { const p = join(w.dirs.reviews, 'pr-42-999999999999.json'); writeFileSync(p, JSON.stringify({ reviewed: true, pr: 42, headCommit: '999999999999aaaa' })); at(p, T0 + 1_000); };
    const o = await run(w, lease('security-review', 42), reviewInv);
    expect([o.ok, o.reason]).toEqual([false, 'stale-head']);
  });

  test('a pregate receipt for another head of the same PR (it moved) = stale-head · an old same-head review file does not hide a new other-head one', async () => {
    const w = world();
    w.onRun = () => { const p = join(w.dirs.green, '42-999999999999-minim5'); mkdirSync(p); at(p, T0 + 5_000); };
    const o = await run(w, lease('judge-candidate', 42), pregateInv);
    expect([o.ok, o.reason]).toEqual([false, 'stale-head']);
    const w2 = world();
    const old = join(w2.dirs.reviews, 'pr-42-abcdef012345.json'); writeFileSync(old, '{}'); at(old, T0 - 60_000);
    w2.onRun = () => { const p = join(w2.dirs.reviews, 'pr-42-999999999999.json'); writeFileSync(p, '{}'); at(p, T0 + 1_000); };
    const r = await run(w2, lease('security-review', 42), reviewInv);
    expect([r.ok, r.reason]).toEqual([false, 'stale-head']);
  });

  test('the capsule template runs its door once — one organ, no transient retry', () => {
    const t = lintAgentDir(join(import.meta.dir, '../../../graphs/loop-agents/_templates/scale-capsule-task'), {});
    expect(t.compiled?.policies.organs_max).toBe(1);
    expect(t.compiled?.policies.transient_retries).toBeUndefined();
  });
});

describe('live ports', () => {
  test('liveElanCapsulePorts reads the real seat-state receipt layout (RES/evidence/PREGATE-GREEN) and the review results dir · places nothing', () => {
    const root = mkdtempSync(join(tmpdir(), 'elan-capsule-live-'));
    const green = join(root, 'seat', 'RES', 'evidence', 'PREGATE-GREEN', '42-abcdef012345-minim5'); mkdirSync(green, { recursive: true }); at(green, T0 + 1_000);
    const reviews = join(root, 'review-results'); mkdirSync(reviews);
    writeFileSync(join(reviews, 'pr-42-abcdef012345.json'), JSON.stringify({ reviewed: true, pr: 42, headCommit: HEAD, verdict: 'pass' })); at(join(reviews, 'pr-42-abcdef012345.json'), T0 + 1_000);
    const ports = liveElanCapsulePorts({ seatStateRoot: join(root, 'seat'), reviewResultsDir: reviews });
    expect(ports.evidence(lease('judge-candidate', 42), pregateInv, T0)?.receiptPath).toBe(green);
    expect(ports.evidence(lease('security-review', 42), reviewInv, T0)?.verdict).toBe('pass');
    expect(ports.place?.(lease('judge-candidate', 42), pregateInv)).toBeNull();
  });
});

describe('agent.yaml scale.elan', () => {
  test('judge-butler and review-loop declare their capsule Elan template and kinds · the template lints', () => {
    const jb = lintAgentDir(join(import.meta.dir, '../../../graphs/loop-agents/judge-butler'), {});
    const rl = lintAgentDir(join(import.meta.dir, '../../../graphs/loop-agents/review-loop'), {});
    expect(jb.compiled?.scale?.elan).toEqual({ template: 'scale-capsule-task', kinds: ['judge-candidate', 'e4-run'] });
    expect(rl.compiled?.scale?.elan).toEqual({ template: 'scale-capsule-task', kinds: ['security-review'] });
    const t = lintAgentDir(join(import.meta.dir, '../../../graphs/loop-agents/_templates/scale-capsule-task'), {});
    expect([t.ok, t.errors]).toEqual([true, []]);
  });
});

describe('REVIEW-LOOP-SCALE-ORGANS-BUDGET (Terra #43807 r1 · door ran vs never ran)', () => {
  test('«budget: organs 0 ≥ 1» (no organ ever ran the door) is an infra wait, not this item\'s failure', async () => {
    const w = world();
    w.done = async () => ({ id: 'elan-scale-capsule-task-56', verdict: 'failed', reason: 'budget: organs 0 ≥ 1' });
    const o = await run(w, lease('security-review', 42), reviewInv);
    expect([o.ok, o.reason, o.outcomeClass]).toEqual([false, 'elan-failed', 'infra']);
  });

  test('«budget: organs 1 ≥ 1» (an organ ran the door · unit unfinished: no review result / door crash) stays a counted failure', async () => {
    for (const reason of ['budget: organs 1 ≥ 1', 'budget: organs 2 ≥ 2']) {
      const w = world();
      w.done = async () => ({ id: 'e', verdict: 'failed', reason });
      const o = await run(w, lease('security-review', 42), reviewInv);
      expect([o.ok, o.reason, o.outcomeClass]).toEqual([false, 'elan-failed', undefined]);
    }
  });

  test('capsuleHealth: 20 door-never-ran refusals leave the window · 20 door-ran-unfinished ones open it (failStreak 20 · ratio 0)', async () => {
    const okRow = { doorOutcome: { ok: true, summary: 'reviewed' } };
    const outcome = async (reason: string) => { const w = world(); w.done = async () => ({ id: 'e', verdict: 'failed', reason }); return run(w, lease('security-review', 42), reviewInv); };
    const neverRan = await outcome('budget: organs 0 ≥ 1');
    const ranUnfinished = await outcome('budget: organs 1 ≥ 1');
    const okWindow = Array.from({ length: 20 }, () => okRow);
    const h0 = capsuleHealth([...okWindow, ...Array.from({ length: 20 }, () => ({ doorOutcome: neverRan }))], 20);
    expect([h0.failStreak, h0.successRatio]).toEqual([0, 1]);
    const h1 = capsuleHealth([...okWindow, ...Array.from({ length: 20 }, () => ({ doorOutcome: ranUnfinished }))], 20);
    expect([h1.failStreak, h1.successRatio]).toEqual([20, 0]);
  });

  test('other Elan failures (wall · ticks budget · self-destruct) stay counted failures', async () => {
    for (const reason of ['budget: wall 30 min', 'budget: ticks 40 ≥ 40', 'self-destruct']) {
      const w = world();
      w.done = async () => ({ id: 'e', verdict: 'failed', reason });
      const o = await run(w, lease('security-review', 42), reviewInv);
      expect(o.outcomeClass).toBeUndefined();
    }
  });
});
