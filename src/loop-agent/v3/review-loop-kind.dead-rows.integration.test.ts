import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadCard } from '../card.js';
import { agentHome } from '../memory.js';
import { withPolicies } from '../policy-context.js';
import type { BodyCtx } from '../runtime.js';
import { emptyReviewLoopState, readReviewLoopState, runKey, writeReviewLoopState } from '../../kit/review-loop/index.js';
import { writeSituation } from '../../kit/liaison/live.js';
import { createReviewLoopBody, liveReviewLoopDeps } from './review-loop-kind.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const now = new Date('2027-01-04T01:00:00.000Z');

function fixture(dead: number, waiting: number, boundary = false) {
  const root = mkdtempSync(join(tmpdir(), 'review-dead-rows-')); roots.push(root);
  const card = loadCard('review-loop');
  const ledger = join(root, 'land-graph'); mkdirSync(ledger, { recursive: true });
  const state = emptyReviewLoopState(); state.retryFailedAt = {};
  const rows = Array.from({ length: dead + waiting }, (_, i) => {
    const pr = 51000 + i; const head = pr.toString(16).padStart(40, '0');
    if (i < dead || boundary) {
      const key = runKey(pr, head); state.retries[key] = boundary ? 1 : 2; state.retryFailedAt![key] = now.toISOString();
    }
    return { at: now.toISOString(), pr, head, event: 'decision', cls: 'review-required' };
  });
  writeFileSync(join(ledger, 'ledger.jsonl'), rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  const home = agentHome(root, 'review-loop'); writeReviewLoopState(home, state);
  const live = liveReviewLoopDeps({ stateRoot: root, card });
  const body = createReviewLoopBody({ stateRoot: root, card }, {
    ...live, currentHeads: () => null, freeSlots: () => 0,   // these numbers are real pull requests too: their real heads would replace the made-up ones
    result: () => null, authorFamilies: () => [],
    decide: pr => ({ pr, primary: 'terra', reviewer: null, order: ['terra'], fallback: [], blocked: {}, claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: '' }),
    judgeRequests: () => [], trainRequests: () => [], identityKey: () => null, sameIdentity: (pr, a, b) => a === b,
  });
  const observe = () => withPolicies(card.policies, async () => body.observe({ now, card } as BodyCtx));
  const situation = () => writeSituation(root, { now: now.toISOString(), targets: { landsPerH: 20, greensPerH: 10 }, landsLastHour: 0, greensLastHour: 0, land: null, hands: null, frozen: [], readyCells: 0, awaitingPregate: [] }, join(root, 'snaps'), { reviewCap: () => 0 });
  return { home, observe, situation };
}

test('ten exhausted rows and five requests retain counts without repeating incidents', async () => {
  const w = fixture(10, 5);
  const before = w.situation();
  const first = await w.observe();
  const afterFirst = readReviewLoopState(w.home);
  const second = await w.observe();
  const afterSecond = readReviewLoopState(w.home);
  expect(before?.reviewWaiting).toBe(5);
  expect(first.kpi).toBe(5);
  expect((afterFirst.kpi as Record<string, unknown> | undefined)?.review_dead_rows).toBe(10);
  expect(afterFirst.incidents.length).toBe(10);
  expect(second.kpi).toBe(5);
  expect((afterSecond.kpi as Record<string, unknown> | undefined)?.review_dead_rows).toBe(10);
  expect(afterSecond.incidents.length).toBe(afterFirst.incidents.length);
  expect(second.incidents ?? []).toHaveLength(0);
});

test('a row at exactly retry_max remains waiting rather than dead', async () => {
  const w = fixture(0, 1, true);
  const observation = await w.observe();
  const state = readReviewLoopState(w.home);
  expect(observation.kpi).toBe(1);
  expect((state.kpi as Record<string, unknown> | undefined)?.review_dead_rows).toBe(0);
  expect(state.incidents).toHaveLength(0);
});
