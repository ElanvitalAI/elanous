import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldScenarios } from './desktop-view-tab-graph-run.js';

const SEEDS = [1, 2, 3] as const;

test('desktop/DESKTOP-VIEW-TAB-GRAPH-RUN is registered and passes direct scenario runs across seeds', async () => {
  const pack = readFileSync(new URL('../../worlds/packs/desktop/desktop-view-tab-graph-run.yaml', import.meta.url), 'utf8');
  const expectations = JSON.parse(
    readFileSync(new URL('../../worlds/expect/desktop/desktop-view-tab-graph-run.json', import.meta.url), 'utf8'),
  ) as { entries: Record<string, { expect: string }> };
  expect(simWorldScenarios.map((scene) => scene.id)).toEqual(['DESKTOP-VIEW-TAB-GRAPH-RUN']);
  expect(pack).toContain('id: DESKTOP-VIEW-TAB-GRAPH-RUN');
  expect(expectations.entries['desktop/DESKTOP-VIEW-TAB-GRAPH-RUN']?.expect).toBe('green');

  for (const seed of SEEDS) {
    const events: unknown[] = [];
    const outcome = await simWorldScenarios[0]!.run({
      seed,
      recorder: { event: (_name: string, data: unknown) => events.push(data) },
    } as never);
    expect(outcome).toEqual({ ok: true });
    expect(events).toHaveLength(1);
  }
});

test('desktop/DESKTOP-VIEW-TAB-GRAPH-RUN passes SimKit legacy and graph engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'desktop-view-tab-graph-run-sim-'));
  try {
    const output = await runSimWorldPackInProcess({
      world: 'desktop',
      packRoot: SIM_WORLD_PACK_ROOT,
      only: 'DESKTOP-VIEW-TAB-GRAPH-RUN',
      seed: 1,
      engine: 'both',
      expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/desktop/desktop-view-tab-graph-run.json'),
      expectBaseFile: null,
      runDir,
    });
    expect(output.rows.map(({ engine, actual, verdict }) => [engine, actual, verdict])).toEqual([
      ['legacy', 'pass', 'pass'],
      ['graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});

test('desktop/DESKTOP-VIEW-TAB-GRAPH-RUN passes through isolated tree CLI for three seeds', async () => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-view-tab-graph-run-cli-'));
  try {
    for (const seed of SEEDS) {
      const runId = `desktop-view-tab-graph-run-${seed}`;
      const result = await simCli(
        ['sim', 'world', 'run', 'desktop', '--only', 'DESKTOP-VIEW-TAB-GRAPH-RUN', '--seed', String(seed), '--run-id', runId],
        { mode: 'spawn', stateRoot: root, configRoot: root, allowPaths: [['sim', 'world', 'run']], timeoutMs: 60_000 },
      );
      expect(result.exitCode).toBe(0);
      const summary = JSON.parse(readFileSync(join(root, 'sim-world', runId, 'summary.json'), 'utf8')) as {
        ok: boolean;
        scenarios: Array<{ scenario: string; verdict: string }>;
      };
      expect(summary.ok).toBe(true);
      expect(summary.scenarios.map((row) => [row.scenario, row.verdict])).toEqual([
        ['DESKTOP-VIEW-TAB-GRAPH-RUN', 'pass'],
      ]);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 300_000);
