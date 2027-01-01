import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './connect-bots-home.js';

test('CONNECT-BOTS-HOME registers and runs the writer and bot stop path', async () => {
  const expectation = JSON.parse(readFileSync('src/ux-sim/worlds/expect/pwa/connect-bots-home.json', 'utf8'));
  const pack = parse(readFileSync('src/ux-sim/worlds/packs/pwa/connect-bots-home.yaml', 'utf8'));
  expect(expectation.entries['pwa/CONNECT-BOTS-HOME'].expect).toBe('green');
  expect(pack.scenarios).toContainEqual({ id: 'CONNECT-BOTS-HOME', module: 'src/ux-sim/sim-world/pwa/connect-bots-home.ts' });
  expect(simWorldScenarios.map(scene => scene.id)).toEqual(['CONNECT-BOTS-HOME']);
  const stateRoot = mkdtempSync(join(tmpdir(), 'connect-bots-home-'));
  try {
    const result = await runSimWorlds({ worldId: 'pwa', only: 'CONNECT-BOTS-HOME', engine: 'legacy', seed: 1, stateRoot, runId: 'connect-bots-home', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios).toEqual([expect.objectContaining({ expected: 'green', actual: 'pass', verdict: 'pass' })]);
    expect(result.ok).toBe(true);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 15000); // source: #64698
