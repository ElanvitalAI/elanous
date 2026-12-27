import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './GOAL-FU-MAIN-1DC34DBE1EA0DC959EB2-PROOF.js';

const id = 'GOAL-FU-MAIN-1DC34DBE1EA0DC959EB2-PROOF';

test('the recovery scene is registered and runs the current test plus historical failure on both engines', async () => {
  expect(simWorldScenarios.map((scene) => scene.id)).toEqual([id]);
  expect(Bun.YAML.parse(readFileSync(`src/ux-sim/worlds/packs/supervisors/${id}.yaml`, 'utf8'))).toEqual({
    schema: 1,
    world: 'supervisors',
    scenarios: [{ id, module: `src/ux-sim/sim-world/supervisors/${id}.ts` }],
  });
  const expectTable = JSON.parse(readFileSync('src/ux-sim/worlds/expect/supervisors/goal-fu-main-1dc34dbe1ea0dc959eb2-proof.json', 'utf8')) as {
    entries: Record<string, { expect: string }>;
  };
  expect(expectTable.entries[`supervisors/${id}`]?.expect).toBe('green');

  const events: string[] = [];
  const direct = await simWorldScenarios[0]!.run({ recorder: { event: (name: string) => events.push(name) } } as never);
  expect(direct).toEqual({ ok: true });
  expect(events).toEqual(['recovery.test-green', 'recovery.historical-test-red']);

  const stateRoot = mkdtempSync(join(tmpdir(), 'glm-recovery-proof-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors',
      seed: 1,
      engine: 'both',
      only: id,
      stateRoot,
      runId: 'glm-recovery-proof',
      expectBaseFile: null,
      isolate: 'inline',
    });
    expect(result.scenarios.map((row) => [row.engine, row.verdict, row.observedReason])).toEqual([
      ['legacy', 'pass', null],
      ['graph', 'pass', null],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 180_000);
