import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runLandTrain, emptyTrainResult, type TrainPorts } from './body.js';
import { parseLandTrainPolicy, type Car } from './plan.js';
import { reviewSettledOn } from './review-dispatch.js';
import { projectReviewLedger } from '../../kit/stage-ledger/review.js';
import { serveQueue, parseQueue } from './queue.js';
import { gitAt } from '../../git-fs/smart-run.js';
import { liveSameReceiptIdentity } from './live.js';
import { emptyReviewLoopState, planReviewTick } from '../../kit/review-loop/index.js';

const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../graphs/policies/land-train.yaml'), 'utf8'));

test('changed receipt identity waits to reboard instead of becoming a hold', async () => {
  const car: Car = { pr: 43669, head: 'old', files: ['src/a.ts'], changedLines: 1, priorRefusals: 0, receipt: 'GREEN' };
  const events: Record<string, unknown>[] = [];
  const ports: TrainPorts = {
    now: () => Date.now(), main: async () => 'main',
    build: async () => ({ commit: null, merged: [], conflicts: [] }),
    check: async () => ({ verdict: 'green', detail: 'green' }),
    land: async () => ({ landed: true, detail: 'landed' }),
    verifyReceipt: async () => ({ why: 'PR-own diff changed', reboard: { to: 'new' } }),
    ledger: e => events.push(e), predictor: () => ({ cars: {}, paths: {} }),
  };
  const root = mkdtempSync(join(tmpdir(), 'receipt-reboard-'));
  try {
    const result = await runLandTrain([car], ports, policy, { root });
    expect(result.sentBack.map(x => x.pr)).toContain(car.pr);
    expect(events.some(e => e.event === 'train.reboard-wait')).toBe(true);
    expect(events.some(e => e.event === 'train.hold')).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('settled review carries only through a measured equal identity', async () => {
  const old = 'a'.repeat(40); const next = 'b'.repeat(40);
  const row = (verdict: string) => ({ schema: 'stage-ledger/1', stage: 'review', id: 'r', phase: 'result', at: '2026-12-07T00:00:00Z', actor: 'X', path: 'other', subject: `43711@${old}`, meta: { pr: 43711, head: old, state: 'result', reviewed: true, verdict, disposition: 'clear', must: [], securityFindings: [] } });
  for (const verdict of ['pass', 'fail']) {
    const proj = projectReviewLedger([row(verdict)] as never);
    expect(reviewSettledOn(proj, 43711, next, (_a, _b, v) => v === verdict)).toBe(true);
    expect(reviewSettledOn(proj, 43711, next, () => false)).toBe(false);
    expect(reviewSettledOn(proj, 43712, next, () => true)).toBe(false);
  }
});

test('an exact-head security FAIL is not cleared by an older same-identity PASS', async () => {
  const old = 'a'.repeat(40), next = 'b'.repeat(40);
  const row = (head: string, verdict: string, securityFindings: string[]) => ({
    schema: 'stage-ledger/1', stage: 'review', id: head, phase: 'result', at: '2026-12-07T00:00:00Z', actor: 'X', path: 'other',
    subject: `43711@${head}`, meta: { pr: 43711, head, state: 'result', reviewed: true, verdict, disposition: verdict === 'pass' ? 'clear' : 'author-card', must: [], securityFindings },
  });
  const proj = projectReviewLedger([row(old, 'pass', []), row(next, 'fail', ['security defect'])] as never);
  expect(reviewSettledOn(proj, 43711, next, () => true)).toBe(false);
  // #43802 review r1: this head's own later PASS settles the review readback (an older same-identity FAIL does not overrule it here ·
  // whether that FAIL still blocks the land is the admission's call — review-hold.ts reviewAdmission · land-review-hold.yaml).
  const oldFail = projectReviewLedger([row(old, 'fail', ['security defect']), row(next, 'pass', [])] as never);
  expect(reviewSettledOn(oldFail, 43711, next, () => true)).toBe(true);
});

test('no review on this head: the newest same-identity review decides (FAIL then PASS = settled · PASS then FAIL = not)', async () => {
  const a = 'a'.repeat(40), b = 'b'.repeat(40), c = 'c'.repeat(40);
  const row = (head: string, verdict: string, at: string) => ({
    schema: 'stage-ledger/1', stage: 'review', id: head, phase: 'result', at, actor: 'X', path: 'other',
    subject: `43711@${head}`, meta: { pr: 43711, head, state: 'result', reviewed: true, verdict, disposition: verdict === 'pass' ? 'clear' : 'author-card', must: verdict === 'pass' ? [] : ['m'], securityFindings: [] },
  });
  const failThenPass = projectReviewLedger([row(a, 'fail', '2026-12-07T01:00:00Z'), row(b, 'pass', '2026-12-07T02:00:00Z')] as never);
  expect(reviewSettledOn(failThenPass, 43711, c, () => true)).toBe(true);
  const passThenFail = projectReviewLedger([row(a, 'pass', '2026-12-07T01:00:00Z'), row(b, 'fail', '2026-12-07T02:00:00Z')] as never);
  expect(reviewSettledOn(passThenFail, 43711, c, () => true)).toBe(false);
  // r2: this head PASS, then a newer same-identity FAIL elsewhere → reopened (not settled) · without identity only this head counts
  const herePassThenFail = projectReviewLedger([row(c, 'pass', '2026-12-07T01:00:00Z'), row(b, 'fail', '2026-12-07T02:00:00Z')] as never);
  expect(reviewSettledOn(herePassThenFail, 43711, c, () => true)).toBe(false);
  expect(reviewSettledOn(herePassThenFail, 43711, c, () => false)).toBe(true);
});

for (const sameTree of [true, false]) test(`head moves after check: rebuilt bundle ${sameTree ? 'reuses equal tree' : 'checks different tree'}`, async () => {
  const car: Car = { pr: 1, head: 'old', files: ['src/a.ts'], changedLines: 1, priorRefusals: 0, receipt: 'GREEN' };
  let verifies = 0; let checks = 0; const builds: string[] = []; const landed: string[] = [];
  const ports: TrainPorts = {
    now: () => Date.now(), main: async () => 'main',
    build: async (_base, cars) => { builds.push(cars[0]!.head); return { commit: `commit-${cars[0]!.head}`, merged: [...cars], conflicts: [] }; },
    check: async () => { checks++; return { verdict: 'green', detail: 'green' }; },
    sameTree: async () => sameTree,
    verifyReceipt: async () => ({ reviewRequired: false, head: ++verifies === 1 ? 'old' : 'new' }),
    land: async (c, r) => { landed.push(`${c.head}:${r.commit}:${r.prs['1']}`); return { landed: true, detail: 'landed' }; },
    ledger: () => {}, predictor: () => ({ cars: {}, paths: {} }),
  };
  const root = mkdtempSync(join(tmpdir(), 'receipt-rebuild-'));
  try {
    await runLandTrain([car], ports, policy, { root });
    expect(builds).toEqual(['old', 'new']);
    expect(landed).toEqual(['new:commit-new:new']);
    expect(checks).toBe(sameTree ? 1 : 2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('reboard queue survives missing GREEN and boards when new GREEN arrives', async () => {
  let queue = [{ pr: 43669, note: '' }];
  let tick = 0; let runs = 0; let skipped = 0; let preserved = false;
  const car: Car = { pr: 43669, head: 'old', files: ['src/a.ts'], changedLines: 1, priorRefusals: 0, receipt: 'GREEN' };
  const result = await serveQueue({
    queue: {
      read: () => queue,
      take: prs => { queue = queue.filter(q => !prs.includes(q.pr)); },
      requeue: rows => { queue = [...rows, ...queue]; },
    },
    resolve: async () => {
      if (runs === 1 && skipped++ === 0) return { cars: [], skipped: [{ pr: car.pr, why: 'no same-head GREEN receipt @new' }] };
      if (runs === 1) preserved = queue.some(q => q.pr === car.pr);
      return { cars: [{ ...car, head: runs ? 'new' : 'old' }], skipped: [] };
    },
    runTrain: async cars => {
      runs++;
      const result = emptyTrainResult(); result.status = 'done';
      if (runs === 1) result.sentBack.push({ pr: car.pr, why: 'reboard-wait: PR-own diff changed' });
      else result.landed.push({ pr: car.pr, head: cars[0]!.head, train: 1 });
      return result;
    },
    ledger: () => {}, wait: async ms => { tick += ms; }, now: () => tick,
    stop: () => runs >= 2 || tick > 1000000,
  }, policy);
  expect(preserved).toBe(true);
  expect(runs).toBe(2);
  expect(result.landed).toEqual([43669]);
});

test('live identity distinguishes main merge, repair commit and missing head in a real git repository', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-identity-git-'));
  try {
    const git = gitAt(root);
    const run = (...args: string[]) => { const r = git(args); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
    run('init', '-q', '-b', 'main'); run('config', 'user.name', 'test'); run('config', 'user.email', 'test@example.test');
    writeFileSync(join(root, 'main.txt'), 'base\n'); run('add', '.'); run('commit', '-qm', 'base');
    run('checkout', '-qb', 'pr'); writeFileSync(join(root, 'change.txt'), 'own\n'); run('add', '.'); run('commit', '-qm', 'own'); const old = run('rev-parse', 'HEAD');
    run('checkout', '-q', 'main'); writeFileSync(join(root, 'main.txt'), 'main update\n'); run('add', '.'); run('commit', '-qm', 'main update');
    run('update-ref', 'refs/remotes/origin/main', 'main'); run('checkout', '-q', 'pr'); run('merge', '-q', '--no-edit', 'main'); const next = run('rev-parse', 'HEAD');
    writeFileSync(join(root, 'change.txt'), 'own repaired\n'); run('add', '.'); run('commit', '-qm', 'repair'); const repair = run('rev-parse', 'HEAD');
    const same = liveSameReceiptIdentity(root);
    expect(same(43669, old, next)).toBe(true);
    expect(same(43669, old, repair)).toBe(false);
    expect(same(43669, old, 'f'.repeat(40))).toBe(false);
    const state = emptyReviewLoopState();
    state.settled[`43669@${old.slice(0, 12)}`] = { at: '', pr: 43669, head: old, reviewer: 'terra', verdict: 'PASS', disposition: 'clear', must: [], edge: [], rejected: [] };
    const plan = (head: string) => planReviewTick({
      waits: [{ pr: 43669, head, since: '' }], state, runStates: new Map(), hasResult: () => false, free: 1, now: new Date(),
      decide: () => ({ reviewer: 'terra', line: '' }),
      policy: { overloadStreakMax: 2, overloadCoolMin: 30, noResultMin: 15, retryMax: 1, retryExpireMin: 60, sameHeadRunMax: 3, reviewWaitingMax: 0, trainRequestMaxAgeMin: 720 },
      sameIdentity: same,
    });
    expect(plan(next).steps).toEqual([]);
    expect(plan(repair).steps[0]?.action).toBe('review');
    expect(plan('f'.repeat(40)).steps[0]?.action).toBe('review');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('head moves again after rebuild check: no stale receipt is landed', async () => {
  const car: Car = { pr: 9, head: 'old', files: ['src/a.ts'], changedLines: 1, priorRefusals: 0, receipt: 'GREEN' };
  let verifies = 0; let lands = 0;
  const ports: TrainPorts = {
    now: () => Date.now(), main: async () => 'main',
    build: async (_base, cars) => ({ commit: `commit-${cars[0]!.head}`, merged: [...cars], conflicts: [] }),
    check: async () => ({ verdict: 'green', detail: 'green' }), sameTree: async () => false,
    verifyReceipt: async () => ({ reviewRequired: false, head: ['old', 'new', 'newer'][Math.min(verifies++, 2)] }),
    land: async () => { lands++; return { landed: true, detail: 'landed' }; },
    ledger: () => {}, predictor: () => ({ cars: {}, paths: {} }),
  };
  const root = mkdtempSync(join(tmpdir(), 'receipt-race-'));
  try {
    const result = await runLandTrain([car], ports, policy, { root });
    expect(lands).toBe(0);
    expect(result.sentBack.map(x => x.pr)).toContain(car.pr);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('duplicate P0 queue line preserves a reboard marker until GREEN', async () => {
  const lines = parseQueue('43669|reboard-wait: changed\n43669|p0 urgent\n');
  expect(lines).toHaveLength(1);
  expect(lines[0]!.note).toMatch(/^p0\b/);
  expect(lines[0]!.note).toContain('reboard-wait:');
});
