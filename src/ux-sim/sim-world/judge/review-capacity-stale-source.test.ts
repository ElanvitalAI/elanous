import { test, expect } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { parse } from 'yaml';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './review-capacity-stale-source.js';
import type { SimWorldScenarioContext } from '../types.js';
import { capacityRowFor } from '../../../kit/op-phase/index.js';
import { liveAgentDefs, livePhasePolicy, readCapacityFields } from '../../../kit/op-phase/live.js';

test('stale review source must not be recorded as current capacity', () => {
  const root = mkdtempSync(join(tmpdir(), 'review-capacity-'));
  try {
    const policy = livePhasePolicy();
    const sub = liveAgentDefs(policy).subs.find(s => s.agentId === 'review-loop')!;
    const now = Date.now();
    const dir = join(root, 'loop-agents/review-loop');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'last-scale.json'), JSON.stringify({ at: new Date(now - sub.capacity.executed!.staleAfterMin! * 60000 - 1).toISOString(), executed: 7, failed: 7 }));
    expect(readCapacityFields(sub, root, now).executed).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('review-loop agent.yaml freshness policy governs every declared capacity field', () => {
  const yaml = parse(readFileSync('graphs/loop-agents/review-loop/agent.yaml', 'utf8'));
  const sub = liveAgentDefs(livePhasePolicy()).subs.find(s => s.agentId === 'review-loop')!;
  const limit = yaml.policies.elan_kpi_max_age_min;
  const fields = ['queue', 'queue_age_min', 'ceiling', 'running', 'executed', 'failed'] as const;
  for (const field of fields) {
    expect(yaml.phase.capacity[field].stale_after_min).toBe(limit);
    expect(sub.capacity[field]?.staleAfterMin).toBe(limit);
  }
  const root = mkdtempSync(join(tmpdir(), 'review-capacity-policy-'));
  try {
    const dir = join(root, 'loop-agents/review-loop');
    mkdirSync(dir, { recursive: true });
    const now = Date.now();
    const observedFailures = 7;
    const values = { queued: 93, oldestQueueAgeMin: 397, maxParallel: yaml.phase.knobs.scale_max_parallel.NORMAL, capsules: observedFailures, executed: observedFailures, failed: observedFailures };
    const source = join(dir, 'last-scale.json');
    writeFileSync(source, JSON.stringify({ ...values, at: new Date(now - limit * 60_000 - 1).toISOString() }));
    const reasons: string[] = [];
    const stale = readCapacityFields(sub, root, now, reasons);
    for (const field of fields) {
      expect(stale[field]).toBeNull();
      expect(reasons.some(reason => reason.startsWith(`${field} `))).toBe(true);
    }
    writeFileSync(source, JSON.stringify({ ...values, at: new Date(now).toISOString() }));
    expect(readCapacityFields(sub, root, now)).toEqual({ queue: 93, queue_age_min: 397, ceiling: 8, running: 7, executed: 7, failed: 7 });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('unchanged non-stale rows retain their existing deduplication', () => {
  const policy = livePhasePolicy();
  const sub = liveAgentDefs(policy).subs.find(s => s.agentId === 'review-loop')!;
  const now = new Date();
  const row = capacityRowFor(sub, 'NORMAL', { executed: null }, {}, null, policy.observed.everyMin, now)!;
  expect(capacityRowFor(sub, 'NORMAL', row.fields, {}, { ...row, why: 'older diagnostic' }, policy.observed.everyMin, now)).toBeNull();
  expect(capacityRowFor(sub, 'NORMAL', row.fields, {}, row, policy.observed.everyMin, now, ['executed stale'] )?.why).toContain('stale');
});

test('judge scene exercises the actual tick, calibration and isolated CLI', async () => {
  const root = mkdtempSync(join(tmpdir(), 'review-capacity-scene-'));
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot: root, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
