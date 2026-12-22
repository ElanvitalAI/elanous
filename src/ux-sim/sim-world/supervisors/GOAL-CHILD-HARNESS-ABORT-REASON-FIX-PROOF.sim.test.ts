import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { implementAbortClass, childAbortReason } from '../../../self-implement/implement-budget.js';
import { classifyCapsuleStage } from '../../../worker/capsule-stage.js';
import { fleetAbortRows, fleetYield } from '../../../kit/fleet-conductor/index.js';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-CHILD-HARNESS-ABORT-REASON-FIX-PROOF.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'abort-proof-'));
  try {
    const ctx = { universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await scene.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('fake requires evidence; terminal failures remain precise', () => {
  for (const [text, want] of [
    ['Documentation mentions --fake-llm', 'other'],
    ['[llm.provider] selected {"source":"fake"}', 'fake-llm'],
    ['error: brain: production capsule refused: fake-llm or unavailable credential\n    at requireLiveCapsuleBrain', 'fake-llm'],
    ['[llm.provider] selected source=fake\n[llm.response] complete provider=fixture', 'other'],
    ['git push failed: non-fast-forward', 'push-fail'],
    ['goal-contract invalid: missing proof', 'contract-refused'],
    ['focused tests failed', 'test-fail'],
    ['nothing to commit', 'no-diff'],
    ['', 'other'],
  ] as const) expect(implementAbortClass(text)).toBe(want);
  expect(classifyCapsuleStage({ reason: 'brain/fake-pinned', summary: '[llm.stream] consume-start provider=fixture' }).reason).not.toBe('brain/fake-pinned');
  expect(childAbortReason('fake-llm', { timedOut: true, changed: false })).toBe('wallclock');
  expect(classifyCapsuleStage({ reason: 'brain/fake-pinned', summary: 'implement-abort=push-fail' }).reason).toBe('ship/push-refused');
});

test('KPI keeps per-body snapshots after a later retry and excludes successful PRs', () => {
  const now = new Date('2026-12-22T00:00:00Z');
  const aborts = fleetAbortRows([
    { id: 'a', body: 'child-harness', state: 'failed', summary: 'implement-abort=push-fail' },
    { id: 'b', body: 'mission', state: 'refused', summary: 'implement-abort=contract-refused' },
    { id: 'c', state: 'done', summary: 'done' },
    { id: 'd', state: 'failed', summary: 'CHILD_RESULT d pr=12' },
  ]);
  const result = fleetYield({ events: [{ ts: now.toISOString(), kind: 'batch-harvested', batch: 'old', aborts }],
    batches: { old: { goals: ['a'] } }, goals: { a: { pr: 99 } }, pregates: [] }, loadFleetConductorPolicy(), now);
  expect(result.kpi.abort_reasons_by_body).toEqual({ 'child-harness': { 'push-fail': 1 }, mission: { 'contract-refused': 1 } });
  expect(result.kpi.abort_batches_measured).toBe(1);
});
