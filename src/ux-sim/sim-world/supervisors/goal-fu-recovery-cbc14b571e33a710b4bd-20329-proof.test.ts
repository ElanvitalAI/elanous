import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './goal-fu-recovery-cbc14b571e33a710b4bd-20329-proof.js';
import { handleRunningList } from '../../../nexus/api/running-work.js';

test('FU-RECOVERY-CBC14B571E33A710B4BD-20329 proof is registered and passes', async () => {
  expect(simWorldScenes('supervisors')?.has('GOAL-FU-RECOVERY-CBC14B571E33A710B4BD-20329-PROOF')).toBe(true);
  expect(sceneModule('supervisors', 'GOAL-FU-RECOVERY-CBC14B571E33A710B4BD-20329-PROOF')).toBe(
    'src/ux-sim/sim-world/supervisors/goal-fu-recovery-cbc14b571e33a710b4bd-20329-proof.ts',
  );
  const root = mkdtempSync(join(tmpdir(), 'fu-recovery-cbc14b-'));
  try {
    const ctx = {
      universeRoot: root,
      seed: 1,
      scenarioId: 'GOAL-FU-RECOVERY-CBC14B571E33A710B4BD-20329-PROOF',
      recorder: { event() {} },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

test('silent peer remains unknown when its response deadline expires', async () => {
  const response = await handleRunningList(new Request('http://local/v1/running'), {
    execRequests: { store: { list: () => [] } } as never,
    runningComputers: {
      ownerId: 'owner',
      // source: #64545 — exercise the immediate expiry boundary.
      timeoutMs: 0,
      computers: () => [{ id: 'peer', name: 'Peer', ownerId: 'owner', call: () => new Promise(() => {}) }],
    },
  }, () => { throw new Error('unexpected fallback'); });
  const body = await response.json() as { items: unknown[]; silentComputers: unknown[] };
  expect(response.status).toBe(200);
  expect(body.items).toEqual([]);
  expect(body.silentComputers).toEqual([{ id: 'peer', name: 'Peer', lastSeen: null }]);
});
