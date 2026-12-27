// JUDGE-SELF-BREACH-ALIAS: an address with its own lever-table row keeps it even when liaison-map aliases it to a merged lead.
import { expect, test } from 'bun:test';
import { loadSelfBreachPolicy, liveSelfLevers, selfBreachActor } from './self-breach-act.js';
import { organId } from '../../loop-agent/organ-id.js';
import { liveSubRxTick } from './rx-levers-live.js';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendRx, loadElanLedgerPolicy, rxRow } from '../elan-ledger/index.js';
import { prescriptionsPath } from './coordinator-observe.js';

test('JUDGE-BUTLER keeps its own self-breach row and levers while aliased to REVIEW-LOOP', () => {
  const policy = loadSelfBreachPolicy();
  expect(organId('JUDGE-BUTLER')).toBe('REVIEW-LOOP'); // #49137 alias stands (mail routing)
  expect(selfBreachActor('JUDGE-BUTLER', policy)).toBe('JUDGE-BUTLER');
  expect(policy.actors[selfBreachActor('JUDGE-BUTLER', policy)]!.kpi).toBe('greens_per_hour');
  expect(selfBreachActor('review-loop', policy)).toBe('REVIEW-LOOP');
  const levers = Object.keys(liveSelfLevers('JUDGE-BUTLER', '/nonexistent-state-root', policy));
  expect(levers).toContain('landed-review-core-request');
  expect(levers).toContain('judge-scene-request');
  expect(levers).not.toContain('reviewer-swap');
});

test('an alias with no row of its own still resolves to its lead', () => {
  const policy = { actors: { 'REVIEW-LOOP': loadSelfBreachPolicy().actors['REVIEW-LOOP']! } };
  expect(selfBreachActor('JUDGE-BUTLER', policy)).toBe('REVIEW-LOOP');
});

test('an alias leaves its lead\'s real prescription untouched on repeated ticks', () => {
  const root = mkdtempSync(join(tmpdir(), 'rx-alias-'));
  try {
    const now = new Date('2026-12-17T05:00:00.000Z');
    const file = prescriptionsPath(root, 'tc');
    appendRx(file, [rxRow({ id: 'tc:stage-jam:judge:judge-queue-jam@2026-12-17T05:00:00.000Z', elan: 'TC',
      kpi: 'judge_queue_median_wait', symptom: 'queue jam', actor: 'REVIEW-LOOP', door: 'd',
      due: '2026-12-17T06:00:00.000Z', verify: 'judge_queue_median_wait <= 240', succession: ['COS', 'OP']
    }, now, loadElanLedgerPolicy())]);
    const before = readFileSync(file, 'utf8');
    expect(liveSubRxTick(root, 'JUDGE-BUTLER', now)).toEqual({ result: null, why: null });
    expect(liveSubRxTick(root, 'judge-butler', now)).toEqual({ result: null, why: null });
    expect(readFileSync(file, 'utf8')).toBe(before);
    const lead = liveSubRxTick(root, 'REVIEW-LOOP', now);
    expect(lead.why).toBeNull();
    expect(lead.result?.actor).toBe('REVIEW-LOOP');
    expect(lead.result?.held).toHaveLength(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('aliased workers do not tick their lead\'s TC rows from their own door', () => {
  for (const a of ['PR-LEAD', 'RAIL-CANARY', 'JUDGE-BUTLER']) {
    expect(organId(a)).not.toBe(a);
    expect(liveSubRxTick('/nonexistent-state-root', a)).toEqual({ result: null, why: null });
  }
});
