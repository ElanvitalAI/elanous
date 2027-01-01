// RELEASE-HEAVY-STEPS-REMOTE — the registered sim scene under bun test.
// C1 picks a fresh-mirror ledger host, E1 skips a stale mirror, U1 fails over, C2 alarms when HQ is last resort.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './goal-release-heavy-steps-remote-proof.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

test('GOAL-RELEASE-HEAVY-STEPS-REMOTE-PROOF · C1 E1 U1 C2', async () => {
  const events: Array<{ kind: string; data: unknown }> = [];
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-release-heavy-'));
  dirs.push(universeRoot);
  const ctx: SimWorldScenarioContext = {
    world: 'supervisors', scenarioId: 'GOAL-RELEASE-HEAVY-STEPS-REMOTE-PROOF', seed: 1, engine: 'legacy', universeRoot,
    recorder: {
      ...createSimWorldRecorder({ dir: join(universeRoot, 'rec'), world: 'supervisors', scenario: 'GOAL-RELEASE-HEAVY-STEPS-REMOTE-PROOF', seed: 1, engine: 'legacy' }),
      event: (kind: string, data: unknown) => { events.push({ kind, data }); },
    },
    readProduct: () => { throw new Error('product file was not requested'); },
    random: () => 0.5, device: () => { throw new Error('no device'); },
  };
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['GOAL-RELEASE-HEAVY-STEPS-REMOTE-PROOF']);
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  const record = events.find((e) => e.kind === 'release.heavy-steps.remote')?.data as {
    firstHost: string; failoverHost: string; hqHost: string; hqLastResort: boolean; hqAlarm: string;
  };
  expect(record.firstHost).toBe('ledger-a');
  expect(record.failoverHost).toBe('ledger-b');
  expect(record.hqHost).toBe('hq');
  expect(record.hqLastResort).toBe(true);
  expect(record.hqAlarm).toContain('HQ last resort');
});

test('supervisors/GOAL-RELEASE-HEAVY-STEPS-REMOTE-PROOF passes seed 1 on both engines', async () => {
  const scenario = simWorldScenarios[0]!;
  expect(scenario.id).toBe('GOAL-RELEASE-HEAVY-STEPS-REMOTE-PROOF');
  for (const engine of ['legacy', 'graph'] as const) {
    const root = mkdtempSync(join(tmpdir(), `release-heavy-${engine}-`));
    dirs.push(root);
    const events: Array<{ name: string; data: unknown }> = [];
    const ctx: SimWorldScenarioContext = {
      world: 'supervisors',
      scenarioId: scenario.id,
      seed: 1,
      engine,
      universeRoot: root,
      recorder: {
        ...createSimWorldRecorder({ dir: join(root, 'rec'), world: 'supervisors', scenario: scenario.id, seed: 1, engine }),
        event: (name, data) => events.push({ name, data }),
      },
      random: () => 0.5,
      device: () => { throw new Error('no devices'); },
      readProduct: () => { throw new Error('Unexpected product read'); },
    };
    const out = await scenario.run(ctx);
    expect(out).toEqual({ ok: true });
    expect(events.some((e) => e.name === 'release.heavy-steps.remote')).toBe(true);
  }
});
