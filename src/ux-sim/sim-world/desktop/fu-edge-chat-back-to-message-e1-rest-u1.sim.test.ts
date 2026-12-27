import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync as readTextFileSync } from 'node:fs';
import { join as joinPath, resolve as resolvePath } from 'node:path';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { proofOnly } from '../../../land-graph/train/proof-only.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './fu-edge-chat-back-to-message-e1-rest-u1.js';

test('FU-EDGE chat back-to-message scene keeps all three contract checks green', async () => {
  const scenario = simWorldScenarios.find((item) => item.id === 'FU-EDGE-CHAT-BACK-TO-MESSAGE-E1-REST-U1');
  expect(scenario).toBeDefined();
  const universeRoot = mkdtempSync(join(tmpdir(), 'fu-edge-chat-back-to-message-'));
  const previousStateDir = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = universeRoot;
  const checks: string[] = [];
  try {
    const result = await scenario!.run({
      world: 'desktop',
      scenarioId: scenario!.id,
      engine: 'legacy',
      seed: 1,
      universeRoot,
      random: () => 0,
      device: () => { throw new Error('Unexpected external device'); },
      readProduct: () => { throw new Error('Unexpected product read'); },
      recorder: {
        event(name: string) {
          if (name === 'desktop.check') checks.push(name);
        },
      } as unknown as SimWorldScenarioContext['recorder'],
    });
    expect(result).toEqual({ ok: true });
    expect(checks).toEqual(['desktop.check', 'desktop.check', 'desktop.check']);
  } finally {
    if (previousStateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previousStateDir;
    rmSync(universeRoot, { recursive: true, force: true });
  }
});

test('proof-only landing evidence accepts the explicit tests-only declaration for this scene PR', () => {
  const policy = parseLandTrainPolicy(readTextFileSync(joinPath(resolvePath(import.meta.dir, '../../../../'), 'graphs/policies/land-train.yaml'), 'utf8'));
  const cell = 'FU-EDGE-CHAT-BACK-TO-MESSAGE-E1-REST-U1';
  const files = [
    { path: 'src/ux-sim/sim-world/desktop/fu-edge-chat-back-to-message-e1-rest-u1.sim.test.ts', removed: '0' },
    { path: 'src/ux-sim/sim-world/desktop/fu-edge-chat-back-to-message-e1-rest-u1.ts', removed: '0' },
    { path: 'src/ux-sim/worlds/expect/desktop/fu-edge-chat-back-to-message-e1-rest-u1.json', removed: '0' },
    { path: 'src/ux-sim/worlds/packs/desktop/fu-edge-chat-back-to-message-e1-rest-u1.yaml', removed: '0' },
  ];
  const facts = {
    ...policy.proofOnly!,
    kinds: policy.systemLands!.kinds,
    names: [cell],
    cells: [{ id: cell, kind: 'code', owner: 'TC' }],
  };

  expect(proofOnly(files, { ...facts, body: '' })).toEqual({
    cell,
    owner: 'TC',
    reason: `proof only: ${cell} asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.`,
  });
  expect(proofOnly(files, {
    ...facts,
    body: 'Changes: tests only — adds focused FU-EDGE-CHAT-BACK-TO-MESSAGE-E1-REST-U1 evidence without changing product behavior.',
  })).toBeNull();
});
