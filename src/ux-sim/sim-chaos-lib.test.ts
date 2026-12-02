// SIM-CHAOS-LIB (0.4.9 P1):
// Verifies the official marketplace plugin pack `packs/sim-chaos-lib`:
//   1. Valid marketplace plugin.json + zero public-export leak markers + all 6 YAML faults on kind: inject.
//   2. One passing scene per fault by name (host-down, quota-exhausted, credential-expired,
//      merge-conflict, mail-flood, slow-llm) PLUS SIM-CHAOS-KONG full provider outage profile.
//   3. Fail-closed checks: unknown fault name, invalid non-inject YAML, and broken recovery paths.

import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { LEAK_MARKERS, scanLeaks } from '../../scripts/public-export.js';
import {
  CORE_CHAOS_FAULT_NAMES,
  defaultChaosPackDir,
  executeChaosScene,
  loadChaosPack,
  parseChaosFaultYaml,
  resolveChaosFault,
} from './sim-chaos-lib.js';

const REPO_ROOT = resolve(import.meta.dir, '../..');

describe('SIM-CHAOS-LIB (0.4.9 P1): marketplace YAML fault plugin pack & 6-fault scene suite', () => {
  test('loads packs/sim-chaos-lib as a valid marketplace plugin with all 6 kinds/inject YAML packs and 0 leak markers', () => {
    const packDir = defaultChaosPackDir(REPO_ROOT);
    const pack = loadChaosPack(packDir);
    expect(pack.pluginName).toBe('sim-chaos-lib');
    expect(pack.pluginVersion).toBe('0.1.0');
    expect([...pack.faults.keys()]).toEqual([...CORE_CHAOS_FAULT_NAMES]);
    for (const fault of pack.faults.values()) {
      expect(fault.schema).toBe(1);
      expect(fault.kind).toBe('inject');
    }
    expect(resolveChaosFault(pack, 'provider-outage').spec.name).toBe('quota-exhausted');
    expect(
      scanLeaks(
        REPO_ROOT,
        [
          'packs/sim-chaos-lib/plugin.json',
          ...CORE_CHAOS_FAULT_NAMES.map((name) => `packs/sim-chaos-lib/faults/${name}.yaml`),
        ],
        LEAK_MARKERS,
      ),
    ).toEqual([]);
  });

  test('passes one declarative scene per fault for all 6 core faults plus SIM-CHAOS-KONG full provider outage', () => {
    const pack = loadChaosPack(defaultChaosPackDir(REPO_ROOT));

    const scenes = [
      {
        id: 'CHAOS-SCENE-HOST-DOWN',
        step: { kind: 'inject' as const, fault: 'host-down', params: { target: 'worker-b' } },
        world: { healthyHosts: ['worker-a', 'worker-b'] },
        expectedFault: 'host-down',
      },
      {
        id: 'CHAOS-SCENE-QUOTA-EXHAUSTED',
        step: { kind: 'inject' as const, fault: 'quota-exhausted' },
        world: { fallbackProviderAvailable: false, resetPauseSupported: true },
        expectedFault: 'quota-exhausted',
      },
      {
        id: 'CHAOS-SCENE-KONG-PROVIDER-OUTAGE',
        step: { kind: 'inject' as const, fault: 'provider-outage', params: { scope: 'all-models' } },
        world: { fallbackProviderAvailable: true },
        expectedFault: 'quota-exhausted',
      },
      {
        id: 'CHAOS-SCENE-CREDENTIAL-EXPIRED',
        step: { kind: 'inject' as const, fault: 'credential-expired' },
        world: { authFailClosed: true, secretRedacted: true, renewalSignalEmitted: true },
        expectedFault: 'credential-expired',
      },
      {
        id: 'CHAOS-SCENE-MERGE-CONFLICT',
        step: { kind: 'inject' as const, fault: 'merge-conflict' },
        world: { forcePushBlocked: true, branchPreserved: true, finisherRouted: true },
        expectedFault: 'merge-conflict',
      },
      {
        id: 'CHAOS-SCENE-MAIL-FLOOD',
        step: { kind: 'inject' as const, fault: 'mail-flood' },
        world: { dedupEnabled: true, p0PriorityLane: true },
        expectedFault: 'mail-flood',
      },
      {
        id: 'CHAOS-SCENE-SLOW-LLM',
        step: { kind: 'inject' as const, fault: 'slow-llm' },
        world: { timeoutGuardActive: true, fallbackProviderAvailable: true, partialStatePreserved: true },
        expectedFault: 'slow-llm',
      },
    ];

    for (const scene of scenes) {
      const receipt = executeChaosScene(pack, { id: scene.id, step: scene.step, world: scene.world });
      expect(receipt.failures, scene.id).toEqual([]);
      expect(receipt.pass, scene.id).toBe(true);
      expect(receipt.kind).toBe('inject');
      expect(receipt.faultName).toBe(scene.expectedFault);
    }

    const kong = executeChaosScene(pack, {
      id: 'CHAOS-SCENE-KONG-CHECK',
      step: { kind: 'inject', fault: 'provider-outage', params: { scope: 'all-models' } },
      world: { fallbackProviderAvailable: true },
    });
    expect(kong.observations.providerOutage).toBe(true);
    expect(kong.observations.recoveryAction).toBe('fallback-provider');
  });

  test('fails closed on unknown fault names, non-inject YAML, and violated recovery contracts', () => {
    const pack = loadChaosPack(defaultChaosPackDir(REPO_ROOT));

    expect(() => resolveChaosFault(pack, 'nonexistent-fault')).toThrow("unknown fault 'nonexistent-fault'");
    expect(() =>
      parseChaosFaultYaml('schema: 1\nkind: observe\nname: bad-fault\ncategory: x\ndescription: y\nparameters: {}\nrecoveryContract: {}\n', 'bad.yaml'),
    ).toThrow("fault kind must be 'inject'");

    const noFallbackHost = executeChaosScene(pack, {
      id: 'CHAOS-FAIL-HOST-DOWN',
      step: { kind: 'inject', fault: 'host-down', params: { target: 'worker-b' } },
      world: { healthyHosts: ['worker-b'] },
    });
    expect(noFallbackHost.pass).toBe(false);
    expect(noFallbackHost.failures).toContain('host-down: no healthy fallback host available for reroute');

    const leakedSecret = executeChaosScene(pack, {
      id: 'CHAOS-FAIL-CREDENTIAL',
      step: { kind: 'inject', fault: 'credential-expired' },
      world: { authFailClosed: true, secretRedacted: false, renewalSignalEmitted: true },
    });
    expect(leakedSecret.pass).toBe(false);
    expect(leakedSecret.failures).toContain('credential-expired: credential material leaked into logs');

    const starvedP0 = executeChaosScene(pack, {
      id: 'CHAOS-FAIL-MAIL-FLOOD',
      step: { kind: 'inject', fault: 'mail-flood' },
      world: { dedupEnabled: true, p0PriorityLane: false },
    });
    expect(starvedP0.pass).toBe(false);
    expect(starvedP0.failures).toContain('mail-flood: P0 priority lane was starved');
  });
});
