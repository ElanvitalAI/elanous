import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classifyObservations, planJobs, rankRegressions, runRemoteJobs } from './sim-run-all-remote.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

test('all worlds are dispatched remotely in scene-sized jobs and missing results stay infra', () => {
  const root = mkdtempSync(join(tmpdir(), 'remote-plan-')); roots.push(root);
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'sim-world-big.yaml'), 'schema: 1\nworld: big\nscenarios:\n  - { id: A, module: src/ux-sim/sim-world/example-scenarios.ts }\n  - { id: B, module: src/ux-sim/sim-world/example-scenarios.ts }\n');
  writeFileSync(join(root, 'sim-world-empty.yaml'), 'schema: 1\nworld: empty\nscenarios: []\n');
  const jobs = planJobs(root);
  expect(jobs).toEqual([{ world: 'big', only: 'A' }, { world: 'big', only: 'B' }, { world: 'empty', only: null }]);
  const seen: string[] = [];
  const observed = runRemoteJobs(jobs, (job) => {
    seen.push(`${job.world}/${job.only}`);
    if (job.only === 'A') return { where: 'remote', rc: 1, stdout: JSON.stringify({ schema: 'sim-world.summary/1', worlds: ['big'], only: 'A', seed: 1, engine: 'both', scenarios: [
      { world: 'big', scenario: 'A', engine: 'legacy', verdict: 'regression' },
      { world: 'big', scenario: 'A', engine: 'graph', verdict: 'infra-error' },
    ] }) };
    if (job.only === 'B') return { where: 'remote', rc: 0, stdout: '{broken' };
    return { where: 'local', rc: 0, stdout: '{}' };
  });
  expect(seen).toEqual(['big/A', 'big/B', 'empty/null']);
  expect(observed.map((row) => row.status)).toEqual(['measured', 'infra', 'infra']);
  expect(observed[0]?.summary?.scenarios.map((row) => row.verdict)).toEqual(['regression', 'infra-error']);
});

test('refused, empty, truncated and thrown results are never measured', () => {
  const jobs = ['A', 'B', 'C', 'D'].map((only) => ({ world: 'big', only }));
  const rows = runRemoteJobs(jobs, (job) => {
    if (job.only === 'A') return { where: 'refused', rc: 75, stdout: '' };
    if (job.only === 'B') return { where: 'remote', rc: 0, stdout: '' };
    if (job.only === 'C') return { where: 'remote', rc: 0, stdout: JSON.stringify({ schema: 'sim-world.summary/1', worlds: ['big'], only: 'C', seed: 1, engine: 'both', scenarios: [] }) };
    throw new Error('timeout');
  });
  expect(rows.map((row) => row.status)).toEqual(['infra', 'infra', 'infra', 'infra']);
});

test('classifies head failures against measured main without inventing success', () => {
  const ids = ['TRUE', 'SAME', 'STALE', 'INFRA', 'MISSING'];
  const jobs = ids.map((only) => ({ world: 'big', only }));
  const head = runRemoteJobs(jobs, (job) => ({ where: 'remote', rc: 1, stdout: JSON.stringify({
    schema: 'sim-world.summary/1', worlds: ['big'], only: job.only, seed: 1, engine: 'both', scenarios: ['legacy', 'graph'].map((engine) => ({
      world: 'big', scenario: job.only, engine, seed: 1, actual: job.only === 'INFRA' ? 'infra-error' : 'fail',
      diffFirstLine: 'failure', verdict: job.only === 'INFRA' ? 'infra-error' : job.only === 'STALE' ? 'unlisted' : 'regression',
    })) }) }));
  const main = runRemoteJobs(jobs.filter((job) => job.only !== 'MISSING'), (job) => ({ where: 'remote', rc: 0, stdout: JSON.stringify({
    schema: 'sim-world.summary/1', worlds: ['big'], only: job.only, seed: 1, engine: 'both', scenarios: ['legacy', 'graph'].map((engine) => ({
      world: 'big', scenario: job.only, engine, seed: 1, actual: job.only === 'SAME' ? 'fail' : 'pass', diffFirstLine: 'failure', verdict: job.only === 'SAME' ? 'regression' : 'pass',
    })) }) }));
  expect(classifyObservations(head, main).filter((row) => row.engine === 'legacy').map((row) => row.classification))
    .toEqual(['true regression', 'same on main', 'stale scene', 'infra', 'unmeasured']);
  expect(classifyObservations(head, [...main, main[0]!])[0]?.classification).toBe('unmeasured');
});

test('top ten ranks measured genuine regressions by distinct affected engines', () => {
  const rows = Array.from({ length: 12 }, (_, i) => ({ world: 'big', scenario: `S${String(i).padStart(2, '0')}`,
    engine: 'legacy', classification: 'true regression' as const, head: 'regression', main: 'pass', reason: 'measured' }));
  const ranked = rankRegressions([...rows, { ...rows[11]!, engine: 'graph' }, rows[11]!,
    { ...rows[0]!, scenario: 'IGNORED', classification: 'infra' }]);
  expect(ranked).toHaveLength(10);
  expect(ranked[0]).toEqual({ world: 'big', scenario: 'S11', affected: 2 });
  expect(ranked[1]).toEqual({ world: 'big', scenario: 'S00', affected: 1 });
  expect(ranked[9]).toEqual({ world: 'big', scenario: 'S08', affected: 1 });
});
