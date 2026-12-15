import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-CLI-WORKER-SOCKET-COMMANDS-PROOF.js';

test('supervisors/GOAL-CLI-WORKER-SOCKET-COMMANDS-PROOF sim scenario passes and matches shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  const pack = readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/GOAL-CLI-WORKER-SOCKET-COMMANDS-PROOF.yaml'), 'utf8');
  expect(pack).toContain('id: GOAL-CLI-WORKER-SOCKET-COMMANDS-PROOF');
  const expectDoc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/GOAL-CLI-WORKER-SOCKET-COMMANDS-PROOF.json'), 'utf8')) as {
    entries?: Record<string, { expect?: string }>;
  };
  expect(expectDoc.entries?.['supervisors/GOAL-CLI-WORKER-SOCKET-COMMANDS-PROOF']?.expect).toBe('green');
  expect(simWorldScenarios.map(scene => scene.id)).toEqual(['GOAL-CLI-WORKER-SOCKET-COMMANDS-PROOF']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-cli-worker-socket-'));
  const events: Array<{ type: string; data: unknown }> = [];
  try {
    const ctx = {
      world: 'supervisors', scenarioId: 'GOAL-CLI-WORKER-SOCKET-COMMANDS-PROOF', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: (type: string, data: unknown) => { events.push({ type, data }); } },
      random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toMatchObject([{ type: 'cli-worker-socket:result', data: { steps: ['send', 'answer:allow', 'steer'], goneSideEffects: 0, line: 'credential value printed 0' } }]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 120_000);
