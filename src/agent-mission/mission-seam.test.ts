// CHAIN-CUT-5 — the late-bound runAgentMission seam reaches the driver's own function, the driver's signature still satisfies the
// seam type (compile-time assignment below), and the split modules re-export the same bindings through driver.ts.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as driver from './driver.js';
import * as backends from './backends.js';
import { runAgentMissionSeam, type RunAgentMissionFn } from './mission-seam.js';

const contract: RunAgentMissionFn = driver.runAgentMission;

describe('agent-mission split (CHAIN-CUT-5)', () => {
  test('the seam returns the driver\'s runAgentMission', () => {
    expect(runAgentMissionSeam()).toBe(contract);
  });

  test('driver.ts re-exports the backends module bindings unchanged', () => {
    expect(driver.codexBackend).toBe(backends.codexBackend);
    expect(driver.claudeBackend).toBe(backends.claudeBackend);
    expect(driver.resolveBackend).toBe(backends.resolveBackend);
    expect(driver.resolveBackendSpawn).toBe(backends.resolveBackendSpawn);
    expect(driver.agentBackendNames()).toEqual(backends.agentBackendNames());
  });

  test('modules on the driver\'s own import graph name no literal path to driver.ts', () => {
    const root = join(import.meta.dir, '..');
    for (const file of ['agent-mission/review-loop.ts', 'agent-mission/claude-subscription.ts', 'agent-mission/tool-install.ts',
      'agent-mission/backends.ts', 'agent-mission/driver-types.ts', 'agent-mission/mission-seam.ts', 'self-dev/dev-pipeline.ts',
      'self-dev/dev-cli.ts', 'self-dev/review-provider-fallback.ts', 'self-implement/executor-contract.ts', 'acp/client.ts',
      'llm/acp-llm/provider.ts', 'kit/review-mix/live.ts']) {
      const src = readFileSync(join(root, file), 'utf8');
      expect({ file, hit: /['"](?:\.\.?\/)+(?:agent-mission\/)?driver\.js['"]\)?/.test(src.replace(/AGENT_MISSION_DRIVER_MODULE: string = '\.\/driver\.js'/, '')) })
        .toEqual({ file, hit: false });
    }
  });
});
