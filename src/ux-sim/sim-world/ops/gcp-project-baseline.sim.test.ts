import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runSimWorlds } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './gcp-project-baseline.js';

test('live status reports that no live check was performed', async () => {
  const events: Array<[string, unknown]> = [];
  const ctx = { recorder: { event: (name: string, data: unknown) => events.push([name, data]) } } as unknown as SimWorldScenarioContext;
  await simWorldScenarios[0]!.run(ctx);
  expect(events.find(([name]) => name === 'gcp.baseline.live-status')?.[1]).toEqual({
    projects: 'unverified', pearlAssets: 'unverified', userFacingLocations: 'unverified',
    vmStates: 'unverified', projectPlacementGuard: 'unverified', syntheticDenial: 'unverified',
    reason: 'live cloud checks were not performed; source search does not establish cloud state or guard absence',
  });
});

test('GCP baseline source checks pass without claiming live cloud state', async () => {
  const root = mkdtempSync(`${tmpdir()}/sim-gcp-baseline-`);
  try {
    const result = await runSimWorlds({
      worldId: 'ops', only: 'GCP-PROJECT-BASELINE', seed: 1, engine: 'legacy',
      stateRoot: root, runId: 'gcp-baseline', expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.scenario, row.verdict])).toEqual([
      ['GCP-PROJECT-BASELINE', 'pass'],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});


test('default entrypoint reads origin/main despite a divergent real git worktree', async () => {
  const cwd = process.cwd();
  const path = 'src/hooks/error-report-cloud.ts';
  const file = join(cwd, path);
  const original = readFileSync(file, 'utf8');
  const commit = execFileSync('git', ['rev-parse', '--verify', 'origin/main^{commit}'], { cwd, encoding: 'utf8' }).trim();
  const baseline = execFileSync('git', ['show', `${commit}:${path}`], { cwd, encoding: 'utf8' });
  const baselineDefault = "const DEFAULT_PROJECT_ID = 'example-project';";
  expect(baseline).toContain(baselineDefault);
  expect(original).toContain(baselineDefault);
  const divergent = original.replace(baselineDefault, "const DEFAULT_PROJECT_ID = 'synthetic-other-project';");
  const events: Array<[string, unknown]> = [];
  const ctx = { recorder: { event: (name: string, data: unknown) => events.push([name, data]) } } as unknown as SimWorldScenarioContext;
  const scene = simWorldScenarios.find(row => row.id === 'GCP-PROJECT-BASELINE')!;
  try {
    writeFileSync(file, divergent);
    expect(readFileSync(file, 'utf8')).not.toContain(baselineDefault);
    expect(await scene.run(ctx)).toEqual({ ok: true });
    expect(events.find(([name]) => name === 'gcp.baseline.provenance')?.[1]).toMatchObject({
      ref: 'origin/main', commit, source: 'git show <commit>:<path>', paths: expect.arrayContaining([path]),
    });
    expect(events.find(([name]) => name === 'gcp.baseline.source-check')?.[1]).toMatchObject({
      errorReportDefaultIsPearl: true,
    });
  } finally {
    writeFileSync(file, original);
  }
});

test('registered divergent-worktree scene reads the pinned commit, not the synthetic worktree', async () => {
  const events: Array<[string, unknown]> = [];
  const ctx = { recorder: { event: (name: string, data: unknown) => events.push([name, data]) } } as unknown as SimWorldScenarioContext;
  const scene = simWorldScenarios.find(row => row.id === 'GCP-PROJECT-BASELINE-DIVERGENT-WORKTREE')!;
  expect(await scene.run(ctx)).toEqual({ ok: true });
  expect(events.find(([name]) => name === 'gcp.baseline.synthetic-worktree')?.[1]).toEqual({
    worktreeDefault: 'synthetic-other-project', baselineDefaultIsPearl: true,
  });
  expect(events.find(([name]) => name === 'gcp.baseline.provenance')?.[1]).toMatchObject({
    ref: 'origin/main', commit: expect.stringMatching(/^[0-9a-f]{40}$/), source: 'git show <commit>:<path>',
  });
});

test('divergent scene is registered in the simulator', async () => {
  const root = mkdtempSync(`${tmpdir()}/sim-gcp-divergent-`);
  try {
    const result = await runSimWorlds({ worldId: 'ops', only: 'GCP-PROJECT-BASELINE-DIVERGENT-WORKTREE',
      seed: 1, engine: 'legacy', stateRoot: root, runId: 'gcp-divergent', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.scenario, row.verdict])).toEqual([
      ['GCP-PROJECT-BASELINE-DIVERGENT-WORKTREE', 'pass'],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
