import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { liveDeskStore } from '../../../kit/gate-desk/live.js';
import { snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { loadReviewRoundsPolicy, readRoundsLedger } from '../../../kit/review-rounds/index.js';
import { loadCard } from '../../../loop-agent/card.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import type { BodyCtx, Observation } from '../../../loop-agent/runtime.js';
import { createReviewLoopBody, liveReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-LOOP-ELAN-BODY-DOORS',
  title: 'Review loop queues one repair only for a fresh, fully evidenced open head',
  async run(ctx) {
    const stateRoot = ctx.universeRoot, card = loadCard('review-loop');
    const now = new Date('2026-12-21T12:00:00Z'), slug = 'fixture/review';
    const env = { stateRoot, card }, mail: string[] = [];
    const live = liveReviewLoopDeps(env, { resolveRepo: () => ({ root: stateRoot, slug }) });
    const body = createReviewLoopBody(env, {
      directRounds: live.directRounds, nowMs: () => +now, landRows: () => [], freeSlots: () => 1,
      decide: () => assert.fail('Unexpected reviewer selection'), start: () => assert.fail('Unexpected review'),
      result: () => null, alive: () => false, logTail: () => '', release() {}, heartbeat() {},
      stop: () => false, writeTriage: () => false, post(key, to) { mail.push(to + '/' + key); return 1; },
    });
    const tick = () => withPolicies(card.policies, async () => {
      const input = { now, card } as BodyCtx;
      const obs = await body.observe(input) as Observation;
      const action = body.plan(obs, input).find(p => p.action === 'review-direction');
      if (action?.target !== 'open') return { ok: false, line: 'Missing review-direction action for open rounds' };
      return body.actions['review-direction']!.run(action.target, { ...input, obs, by: 'test' });
    });
    const dir = join(stateRoot, 'review-results'), path = snapshotPath(stateRoot, { slug });
    mkdirSync(dir, { recursive: true });
    mkdirSync(dirname(path), { recursive: true });
    const head = 'b'.repeat(40);
    const snapshot = (fetchedAt: number) => writeFileSync(path, JSON.stringify({ v: 1, slug, fetchedAt,
      prs: [41, 42, 43, 44].map(number => ({ number, headRefOid: head, files: [{ path: 'src/work.ts' }] })) }));
    function save(pr: number, round: number, mustFix: string[] | null) {
      const headCommit = (round === 1 ? 'a' : 'b').repeat(40);
      writeFileSync(join(dir, `pr-${pr}-${headCommit.slice(0, 12)}.json`), JSON.stringify({
        pr, headCommit, at: new Date(+now - (3 - round) * 1000), reviewed: true, verdict: 'fail', mustFix,
        reviewRounds: { v: 1, round, r1Core: { total: 1, open: 1 }, merge: { mergeable: 'MERGEABLE' } },
      }));
    }
    for (const pr of [41, 42, 43]) save(pr, 1, ['Missing input validation']);
    save(41, 2, ['Missing input validation']);
    save(42, 2, null); // unreadable facts, while #43 has only a superseded result
    const desk = liveDeskStore(stateRoot), policy = loadReviewRoundsPolicy();
    snapshot(0);
    try {
      const result = await tick();
      return simWorldFailure(result.ok ? 'Accepted a stale snapshot' : result.line);
    } catch (error) {
      if (!(error instanceof Error && error.message === 'Open PR snapshot missing or stale')) throw error;
    }
    assert.deepEqual([readRoundsLedger(stateRoot, policy), desk.list(), mail], [[], [], []]);
    snapshot(+now);
    assert.equal((await tick()).ok, true);
    assert.equal((await tick()).ok, true);
    const rows = readRoundsLedger(stateRoot, policy), jobs = desk.list();
    ctx.recorder.event('review.direction', { rows: rows.map(r => [r.pr, r.kind]), jobs: jobs.length, mail });
    assert.deepEqual(rows.filter(r => r.kind === 'review-direction').map(r => [r.pr, r.by, r.choice, r.facts?.repeated]),
      [[41, 'REVIEW-LOOP', 'fleet-repair', 1]]);
    assert.deepEqual(rows.filter(r => r.kind === 'review-direction-required').map(r => [r.pr, r.owner, r.notified]),
      [[42, 'REVIEW-LOOP', true]]);
    assert.deepEqual(mail, ['REVIEW-LOOP/review-direction-42-' + head]);
    assert.deepEqual(jobs.map(j => [j.kind, j.status, j.params.pr, j.params.head, j.params.exclude_hq]),
      [['review-repair', 'queued', '41', head, 'true']]);
    assert.ok(!rows.some(r => r.pr === 43));

    // A readable alternate for the same head cannot replace the broken canonical review.
    save(44, 1, ['Missing input validation']);
    save(44, 2, ['Missing input validation']);
    const canonical = join(dir, `pr-44-${head.slice(0, 12)}.json`);
    writeFileSync(join(dir, `other-44-${head.slice(0, 12)}.json`), readFileSync(canonical));
    writeFileSync(canonical, '{broken');
    assert.equal((await tick()).ok, true);
    const after = readRoundsLedger(stateRoot, policy).filter(r => r.pr === 44);
    const observed = { required: after.some(r => r.kind === 'review-direction-required'),
      actions: after.filter(r => r.kind === 'review-direction' || r.kind === 'review-act').length,
      jobs: desk.list().filter(j => j.params.pr === '44').length };
    const expected = { required: true, actions: 0, jobs: 0 };
    if (JSON.stringify(observed) !== JSON.stringify(expected))
      return simWorldFailure(JSON.stringify({ observed, expected }), 'Broken canonical review must request direction without action');
    return { ok: true };
  },
}];
