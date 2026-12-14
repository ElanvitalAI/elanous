import { afterEach, expect, spyOn, test } from 'bun:test';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import * as stage from '../../kit/stage-ledger/review.js';
import { liveReviewIo } from '../../kit/stage-ledger/review-live.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isInsideOpsRoot } from '../../instance/test-write-guard.js';
import { loadCard } from '../card.js';
import { agentHome } from '../memory.js';
import { withPolicies } from '../policy-context.js';
import type { BodyCtx } from '../runtime.js';
import { emptyReviewLoopState, readReviewLoopState, runKey, writeReviewLoopState } from '../../kit/review-loop/index.js';
import { writeSituation } from '../../kit/liaison/live.js';
import { loadIncidentPolicy, raise, readIncidents } from '../../kit/incident/index.js';
import { createReviewLoopBody, liveReviewLoopDeps } from './review-loop-kind.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const now = new Date('2027-01-04T01:00:00.000Z');

function fixture(dead: number, waiting: number, boundary = false) {
  const base = isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir();
  const root = mkdtempSync(join(base, 'review-dead-rows-')); roots.push(root);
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
    ...live, freeSlots: () => 0, result: () => null, authorFamilies: () => [],
    decide: pr => ({ pr, primary: 'terra', reviewer: null, order: ['terra'], fallback: [], blocked: {}, claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: '' }),
    judgeRequests: () => [], trainRequests: () => [], identityKey: () => null, sameIdentity: (pr, a, b) => a === b,
  });
  const observe = () => withPolicies(card.policies, async () => body.observe({ now, card } as BodyCtx));
  const situation = () => writeSituation(root, { now: now.toISOString(), targets: { landsPerH: 20, greensPerH: 10 }, landsLastHour: 0, greensLastHour: 0, land: null, hands: null, frozen: [], readyCells: 0, awaitingPregate: [] }, join(root, 'snaps'), { reviewCap: () => 0 });
  const policy = loadIncidentPolicy().policy;
  if (!policy) throw new Error('incident policy unreadable');
  const incidentIo = { stateRoot: root, policy };
  const process = async () => {
    const observation = await observe();
    for (const incident of observation.incidents ?? []) {
      const result = raise(incidentIo, { ...incident, by: card.address }, now);
      expect(result.outcome).not.toBe('refused');
    }
    return observation;
  };
  const incidents = () => readIncidents(incidentIo).filter(i => i.key.startsWith('review-loop:no-result:'));
  return { root, home, observe, process, incidents, situation };
}

test('temporary ledger returns five waiting heads and ten exhausted rows in one KPI object', () => {
  const w = fixture(10, 5);
  const situation = w.situation();
  expect({ review_waiting: situation?.reviewWaiting, review_dead_rows: situation?.reviewDeadRows }).toEqual({ review_waiting: 5, review_dead_rows: 10 });
});

test('ten exhausted rows and five requests retain counts without repeating incidents', async () => {
  const w = fixture(10, 5);
  const before = w.situation();
  const first = await w.process();
  const firstIncidents = w.incidents();
  const afterFirst = readReviewLoopState(w.home);
  const second = await w.process();
  const secondIncidents = w.incidents();
  const afterSecond = readReviewLoopState(w.home);
  expect(before?.reviewWaiting).toBe(5);
  expect(first.kpi).toBe(5);
  expect(first.facts?.[0]).toContain('대기 5');
  expect((afterFirst.kpi as Record<string, unknown> | undefined)?.review_dead_rows).toBe(10);
  expect(firstIncidents.length).toBe(10);
  expect(afterFirst.incidents.length).toBe(10);
  expect(second.kpi).toBe(5);
  expect((afterSecond.kpi as Record<string, unknown> | undefined)?.review_dead_rows).toBe(10);
  expect(secondIncidents.length).toBe(firstIncidents.length);
  expect(afterSecond.incidents.length).toBe(afterFirst.incidents.length);
  expect(second.incidents ?? []).toHaveLength(0);
  expect(w.situation()?.reviewWaiting).toBe(5);
});

test('situation uses one stage-ledger snapshot when an exhausted row arrives during the read', () => {
  const w = fixture(2, 0);
  const io = liveReviewIo(w.root)!;
  for (const pr of [51000, 51001]) {
    expect(stage.requestReview(io, { pr, head: pr.toString(16).padStart(40, '0'), actor: 'REVIEW-LOOP', via: 'review-loop' }, now)).toMatchObject({ ok: true });
  }
  const path = join(w.root, 'stage-ledger', 'review.jsonl');
  const lines = readFileSync(path, 'utf8').trim().split('\n');
  expect(lines).toHaveLength(2);
  writeFileSync(path, `${lines[0]}\n`);
  const original = stage.fileReviewLedgerStore;
  let reads = 0;
  const spy = spyOn(stage, 'fileReviewLedgerStore').mockImplementation(root => {
    const store = original(root);
    return { ...store, read: () => {
      const result = store.read();
      if (++reads === 1) appendFileSync(path, `${lines[1]}\n`);
      return result;
    } };
  });
  try {
    const situation = w.situation();
    expect(situation?.reviewWaiting).toBe(0);
    expect(situation?.reviewQueue?.waiting).toBe(0);
    expect(reads).toBe(1);
    expect(readFileSync(path, 'utf8').trim().split('\n')).toHaveLength(2);
  } finally { spy.mockRestore(); }
});

test('situation excludes exhausted rows after the review stage ledger is created', async () => {
  const w = fixture(10, 5);
  await w.observe();
  await w.observe();
  expect(w.situation()?.reviewWaiting).toBe(5);
});

test('expired retry budget is waiting before and after stage ledger creation', async () => {
  const w = fixture(1, 0);
  const state = readReviewLoopState(w.home);
  const key = Object.keys(state.retries)[0]!;
  state.retryFailedAt![key] = '2026-01-01T00:00:00.000Z';
  writeReviewLoopState(w.home, state);
  expect(w.situation()?.reviewWaiting).toBe(1);
  const observation = await w.observe();
  expect(observation.kpi).toBe(1);
  expect(observation.incidents ?? []).toHaveLength(0);
  expect(w.situation()?.reviewWaiting).toBe(1);
  expect(readReviewLoopState(w.home).retries[key]).toBeUndefined();
});

test('a row at exactly retry_max remains waiting rather than dead', async () => {
  const w = fixture(0, 1, true);
  expect(w.situation()?.reviewWaiting).toBe(1);
  const observation = await w.observe();
  expect(w.situation()?.reviewWaiting).toBe(1);
  const state = readReviewLoopState(w.home);
  expect(observation.kpi).toBe(1);
  expect((state.kpi as Record<string, unknown> | undefined)?.review_dead_rows).toBe(0);
  expect(state.incidents).toHaveLength(0);
});
