import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { checkSyntheticCanary, syntheticGoal } from './synthetic.js';

// All bytes and terminal claims below are fabricated in-memory, not provenance or KPI evidence.
const snapshots = [
  { cell: 'incident-clock-p1' as const, policyText: 'clock_min: {P1: 73}' },
  { cell: 'organ-pack-count' as const, files: [{ path: 'plugins/a/plugin.yaml', text: 'organ: a.yaml' }] },
  { cell: 'cron-trigger-count' as const, files: [{ path: 'graphs/triggers/a.yaml', text: "loop: {trigger: {cron: '* * * * *'}}" }] },
];
const hash = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

test('synthetic snapshots bind the same run, unit, worker, goal, terminal and output', () => {
  for (const snapshot of snapshots) {
    const runId = 'r1', unitId = 'u1', elan = 'e1';
    const goal = syntheticGoal(snapshot);
    const body = `headline_value: ${snapshot.cell === 'incident-clock-p1' ? 73 : 1}`;
    const goalSha256 = hash(goal), outputSha256 = hash(body);
    const terminalSha256 = hash(JSON.stringify(['elan-canary-terminal@1', runId, unitId, elan, goalSha256, 'done', outputSha256]));
    const evidence = { runId, unitId, elan, goalSha256, outputSha256, terminalSha256, verdict: 'done' as const };
    const input = { runId, unitId, elan, snapshot, goal, body, evidence };
    expect(checkSyntheticCanary(input)).toEqual({ ok: true, reason: 'synthetic check only; no live provenance or KPI' });
    for (const changed of [
      { ...input, runId: 'another' }, { ...input, unitId: 'another' }, { ...input, elan: 'another' },
      { ...input, runId: '' }, { ...input, goal: goal + 'changed' }, { ...input, body: body + 'changed' },
      { ...input, snapshot: snapshots[(snapshots.indexOf(snapshot) + 1) % snapshots.length]! },
      { ...input, evidence: { ...evidence, verdict: 'failed' as const } },
      { ...input, evidence: { ...evidence, terminalSha256: undefined } },
      { ...input, evidence: { ...evidence, goalSha256: undefined } },
      { ...input, evidence: { ...evidence, outputSha256: '0'.repeat(64) } },
    ]) expect(checkSyntheticCanary(changed).ok).toBe(false);
    // Even a fresh, internally consistent terminal digest cannot make a wrong answer correct.
    const wrong = 'headline_value: 999';
    const wrongHash = hash(wrong);
    const wrongTerminal = hash(JSON.stringify(['elan-canary-terminal@1', runId, unitId, elan, goalSha256, 'done', wrongHash]));
    expect(checkSyntheticCanary({ ...input, body: wrong, evidence: { ...evidence, outputSha256: wrongHash, terminalSha256: wrongTerminal } }).ok).toBe(false);
  }
});
