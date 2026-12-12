import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../../ux-sim/sim-world/kernel.js';
import { planGuardian, type GuardianView } from '../../guardian-agent/body.js';
import { guardianPolicyDefaults } from '../guardian-pulse/hardening.js';

test('guardian only proposes verified hand hosts with headroom', () => {
  const policy = guardianPolicyDefaults();
  const eligible = 'scene-ready';
  const view = {
    now: new Date(),
    probes: [eligible, 'scene-unverified'].map(host => ({ host, reachable: true, load1: 0, ncpu: 1 })),
    procs: new Map(),
    registry: new Map(),
    ready: { total: 2 * policy.scaleRatio, p0: 0 },
    hands: [],
    policy,
    handScaleHosts: () => new Set([eligible]),
  } satisfies GuardianView;
  expect(planGuardian(view).scaleUp?.hosts).toEqual([eligible, eligible]);
});

describe('GUARDIAN-HEADROOM-EXCLUDE-CROWN-DEVICES', () => {
  const packRoot = resolve(import.meta.dir, '../../ux-sim/worlds');
  const id = 'GUARDIAN-HEADROOM-EXCLUDE-CROWN-DEVICES';
  for (const seed of [1, 2, 3]) { // CONTRACT proof_budget.seeds
    test(`seed ${seed} on both sim engines`, async () => {
      const runDir = mkdtempSync(join(tmpdir(), 'sim-guardian-headroom-'));
      try {
        const result = await runSimWorldPackInProcess({
          world: 'supervisors', packRoot, only: id, seed, engine: 'both', runDir,
          expectFile: join(packRoot, 'expect/supervisors/guardian-headroom-exclude-crown-devices.json'),
          expectBaseFile: null,
        });
        expect(result.rows.map(row => [row.engine, row.actual, row.verdict, row.diffFirstLine])).toEqual([
          ['legacy', 'pass', 'pass', null], ['graph', 'pass', 'pass', null],
        ]);
      } finally {
        rmSync(runDir, { recursive: true, force: true });
      }
    });
  }
});
