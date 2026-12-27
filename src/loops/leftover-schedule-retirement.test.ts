import { readGraphFile } from '../graph-v2/graph-document.js';
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { approvedRetirementCoverage, retirementEvidence } from '../ux-sim/sim-world/supervisors/leftover-schedule-retirement.js';
import type { RetirementEvidence } from './leftover-schedule-retirement.js';
import { verifyLeftoverScheduleRetirement } from './leftover-schedule-retirement.js';

const verify = (evidence: RetirementEvidence) => verifyLeftoverScheduleRetirement(evidence, approvedRetirementCoverage());

test('requires approved rc=0 receipts and a subsequent complete time map with zero leftovers', () => {
  const evidence = retirementEvidence();
  expect(verify(evidence)).toEqual({ ok: true, errors: [], remaining: [] });
  expect(verify({ ...evidence, approval: undefined }).ok).toBe(false);
  expect(verify({ ...evidence, receipts: evidence.receipts.slice(1) }).ok).toBe(false);
  expect(verify({
    ...evidence, after: { ...evidence.after, coverage: evidence.after.coverage.slice(1) },
  }).errors).toEqual([expect.stringContaining('Missing remeasurement coverage')]);
  expect(verify({
    ...evidence, after: { ...evidence.after, at: evidence.receipts[0]!.at },
  }).ok).toBe(false);
});

test('rejects a remeasurement before a later removal attempt, even if an earlier attempt succeeded', () => {
  const evidence = retirementEvidence();
  evidence.receipts.push({ ...evidence.receipts[0]!, at: evidence.after.at, rc: 1 });
  expect(verify(evidence).ok).toBe(false);
});

test('recognizes leftovers next to shell operators and cron input separators', () => {
  for (const suffix of ['; echo done', '&& echo done', '>output', '%input']) {
    const evidence = retirementEvidence();
    const row = evidence.before.rows.find(row => row.source === 'crontab')!;
    const leftover = { ...row, command: `${row.command}${suffix}` };
    evidence.after.rows = [leftover];
    expect(verify(evidence).remaining).toEqual([leftover]);
  }
});

test('rejects blank scheduler coverage even when both captures list it', () => {
  const evidence = retirementEvidence();
  const coverage = evidence.before.coverage.map(scope => scope.source === 'trigger' ? { ...scope, scope: ' ' } : scope);
  evidence.before.coverage = coverage;
  evidence.after.coverage = coverage;
  expect(verify(evidence).ok).toBe(false);
});

test('requires each approved scheduler scope in both captures', () => {
  const evidence = retirementEvidence();
  const substituted = evidence.before.coverage.map(scope => scope.source === 'trigger' ? { ...scope, scope: 'another-registry' } : scope);
  evidence.before.coverage = substituted;
  evidence.after.coverage = substituted;
  expect(verify(evidence).errors).toEqual([
    expect.stringContaining('Missing baseline coverage'),
    expect.stringContaining('Missing remeasurement coverage'),
  ]);
});

test('requires the scope manifest to come from the same OP decision', () => {
  expect(verifyLeftoverScheduleRetirement(retirementEvidence(), {
    ...approvedRetirementCoverage(), decisionRef: 'another-decision',
  }).ok).toBe(false);
});

test('the federation analyst collects before analysis and routes collection failure to failed', () => {
  const load = (file: string) => readGraphFile(new URL(`../../graphs/triggers/${file}`, import.meta.url).pathname);
  const graph = load('fed-analyst-agent.yaml');
  const recipes = load('recipes.yaml');
  expect(graph.entry_node).toBe('collect');
  expect(graph.nodes).toContainEqual(expect.objectContaining({ node_id: 'collect', recipe: 'cmd:fed-analyst-collect' }));
  expect(recipes['fed-analyst-collect'].command).toContain('fed snapshot --quiet');
  expect(graph.edges.find((edge: { from: string }) => edge.from === graph.entry_node)?.map)
    .toEqual({ ok: 'tick', fail: 'failed', error: 'failed' });
});
