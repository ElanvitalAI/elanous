import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';
import { simWorldScenarios } from './sim-world/supervisors/goal-fu-recovery-a762efe1ebe4712b4302-18264-proof.js';

const id = 'GOAL-FU-RECOVERY-A762EFE1EBE4712B4302-18264-PROOF';

test('guest readiness recovery proof is registered and green on both engines', async () => {
  expect(simWorldScenarios.map((scene) => scene.id)).toEqual([id]);
  const pack = Bun.YAML.parse(readFileSync('src/ux-sim/worlds/packs/supervisors/goal-fu-recovery-a762efe1ebe4712b4302-18264-proof.yaml', 'utf8'));
  expect(pack).toEqual({ schema: 1, world: 'supervisors', scenarios: [{ id, module: 'src/ux-sim/sim-world/supervisors/goal-fu-recovery-a762efe1ebe4712b4302-18264-proof.ts' }] });
  const expectTable = JSON.parse(readFileSync('src/ux-sim/worlds/expect/supervisors/goal-fu-recovery-a762efe1ebe4712b4302-18264-proof.json', 'utf8')) as { entries: Record<string, { expect?: string }> };
  expect(expectTable.entries[`supervisors/${id}`]?.expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'guest-readiness-proof-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: id, stateRoot: root, runId: 'guest-readiness-proof', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map((row) => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 240_000);
