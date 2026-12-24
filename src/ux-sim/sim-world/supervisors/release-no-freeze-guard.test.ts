import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultIncidentModePolicyPath, loadIncidentModePolicy, openIncident } from '../../../ops/incident-mode.js';
import { enableLandingFreeze } from '../../../release-loop/landing-freeze.js';
import { runSimWorldPackInProcess, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';

// A loaded repair host took 64 seconds to run the two engines and collect run metadata.
const maintenanceReplayTimeoutMs = 120_000;

test('RELEASE-NO-FREEZE-GUARD-7 completes both maintenance graphs during publication', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-maint-publication-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors',
      only: 'RELEASE-NO-FREEZE-GUARD-7',
      engine: 'both',
      seed: 7,
      stateRoot: root,
      runId: 'release-no-freeze-guard',
      expectBaseFile: null,
      isolate: 'inline',
    });
    expect(result.scenarios.map(({ scenario, actual, verdict }) => ({ scenario, actual, verdict })))
      .toEqual(Array.from({ length: 2 }, () => ({
        scenario: 'RELEASE-NO-FREEZE-GUARD-7',
        actual: 'pass',
        verdict: 'pass',
      })));
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, maintenanceReplayTimeoutMs);

test('RELEASE-NO-FREEZE-GUARD-7 rejects landing and rail under their persisted freezes', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'sim-maint-publication-frozen-'));
  const scenario = 'RELEASE-NO-FREEZE-GUARD-7';
  try {
    const stateRoot = join(runDir, '.universe', scenario);
    const now = new Date('2026-12-01T05:00:00Z');
    // Landing admission reads the wall clock, unlike the incident's injected simulation clock.
    enableLandingFreeze({ reason: 'Negative control for landing admission', by: 'simulation' }, stateRoot);
    const policy = loadIncidentModePolicy(defaultIncidentModePolicyPath(join(import.meta.dir, '../../../..')));
    openIncident({
      stateRoot,
      policy,
      openedBy: policy.allowedOpeners[0]!,
      incidentId: 'sim-maint-publication-freeze',
      summary: 'Negative control for maintenance admission',
      now: () => now,
    });
    const result = await runSimWorldPackInProcess({
      world: 'supervisors',
      only: scenario,
      engine: 'graph',
      seed: 7,
      runDir,
      packRoot: SIM_WORLD_PACK_ROOT,
      expectFile: join(SIM_WORLD_PACK_ROOT, 'sim-world-expect.json'),
      expectBaseFile: null,
    });
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({
      scenario,
      actual: 'fail',
      verdict: 'regression',
      diffFirstLine: expect.stringContaining('landing blocked=true, rail blocked=true'),
    });
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, maintenanceReplayTimeoutMs);
