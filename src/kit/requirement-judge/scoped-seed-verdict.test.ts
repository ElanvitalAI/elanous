// JUDGE-SCENE-FAIL-REASON (12-10 · 15 cells «no-receipt» for 10 h): a pinned seed that ran and did not pass says WHY, and its
// bound summary is kept for the judge (unmet → the writer) instead of «no receipt» → the same head re-run every retry window.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadSimEvidencePolicy, scopedSeedVerdict } from './sim-evidence.js';

const policy = loadSimEvidencePolicy();
const head = '11452f19c8f9245f4163dc13a9dbff25dad4839c';
const exp = { runId: `44793-${head.slice(0, 12)}-s1-HEAL-LADDER-SURGERY-QUICKWIN`, head, scene: 'HEAL-LADDER-SURGERY-QUICKWIN', world: 'supervisors', seed: 1 };
const summary = (verdict: string, expected: 'red' | 'green' | null, over: Record<string, unknown> = {}) => JSON.stringify({
  schema: 'sim-world.summary/1', runId: exp.runId, seed: 1, sourceHead: head, ok: true,
  scenarios: policy.engines.map(engine => ({ engine, world: exp.world, scenario: exp.scene, seed: 1, verdict, expected, observedReason: expected === 'red' ? 'baseline-red' : null })),
  ...over,
});

describe('scopedSeedVerdict', () => {
  test('a passing seed passes', () => {
    expect(scopedSeedVerdict(summary(policy.passVerdicts[0]!, 'green'), exp, policy)).toEqual({ pass: true });
  });
  test('a measured C1 baseline (xfail · expects RED) is a bound failing verdict that names why', () => {
    const v = scopedSeedVerdict(summary('xfail', 'red'), exp, policy);
    expect(v.pass).toBe(false);
    if (v.pass) return;
    expect(v.bound).toBe(true);
    expect(v.expectsRed).toBe(true);
    expect(v.why).toContain('xfail@');
    expect(v.why).toContain('still expects RED');
  });
  test('a summary of another head / run is not bound (never written for the judge)', () => {
    const v = scopedSeedVerdict(summary('xfail', 'red', { sourceHead: 'f'.repeat(40) }), exp, policy);
    expect(v).toMatchObject({ pass: false, bound: false });
  });
  test('no summary / unreadable → not bound', () => {
    expect(scopedSeedVerdict(undefined, exp, policy)).toMatchObject({ pass: false, bound: false });
    expect(scopedSeedVerdict('{', exp, policy)).toMatchObject({ pass: false, bound: false });
  });
});

test('execScene keeps the bound failing summary and the reason (no bare «missing or invalid»)', () => {
  const src = readFileSync(join(import.meta.dir, '../gate-desk/live.ts'), 'utf8');
  const body = src.slice(src.indexOf('function execScene('), src.indexOf('function execRiskDryrun('));
  expect(body).toContain('scopedSeedVerdict(');
  expect(body).toContain('failing.set(runId, summary)');
  expect(body).not.toContain("'sim receipt missing or invalid for the pinned checkout'");
});
