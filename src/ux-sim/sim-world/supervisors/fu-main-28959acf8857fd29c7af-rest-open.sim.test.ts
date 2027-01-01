import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './fu-main-28959acf8857fd29c7af-rest-open.js';

test('office membership changes preserve working peers', async () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual(['FU-MAIN-28959ACF8857FD29C7AF-REST-OPEN']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'wingrid-rest-open-'));
  try {
    const ctx = { world: 'supervisors', scenarioId: 'FU-MAIN-28959ACF8857FD29C7AF-REST-OPEN', engine: 'legacy', seed: 1, universeRoot, random: () => 0 } as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});

test('registered supervisor scene runs through the isolated SimKit CLI', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wingrid-rest-open-cli-'));
  const id = 'FU-MAIN-28959ACF8857FD29C7AF-REST-OPEN';
  try {
    const result = await simCli(['sim', 'world', 'run', 'supervisors', '--only', id, '--seed', '1', '--run-id', id], {
      // source: src/ux-sim/sim-world/desktop/GOAL-OFFICE-RELAY-CROSS-PC-HANDOFF-PROOF.sim.test.ts
      mode: 'spawn', stateRoot: root, configRoot: root, allowPaths: [['sim', 'world', 'run']], timeoutMs: 60_000,
    });
    expect(result.exitCode).toBe(0);
    const summary = JSON.parse(readFileSync(join(root, 'sim-world', id, 'summary.json'), 'utf8'));
    expect(summary.ok).toBe(true);
    expect(summary.scenarios.map((row: { scenario: string; verdict: string }) => [row.scenario, row.verdict])).toEqual([[id, 'pass']]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
// source: src/ux-sim/sim-world/desktop/GOAL-OFFICE-RELAY-CROSS-PC-HANDOFF-PROOF.sim.test.ts
}, 180_000);
