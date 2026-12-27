import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-SMALLFIX-1219-46911-PROOF.js';

test('GOAL-SMALLFIX-1219-46911-PROOF: merged head passes DR ladder handback, cron, and land admission', async () => {
  const root = join(import.meta.dir, '../../../..');
  const pack = readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/GOAL-SMALLFIX-1219-46911-PROOF.yaml'), 'utf8');
  const expected = JSON.parse(
    readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/GOAL-SMALLFIX-1219-46911-PROOF.json'), 'utf8'),
  ) as { entries: Record<string, { expect: string }> };
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['GOAL-SMALLFIX-1219-46911-PROOF']);

  for (const scene of simWorldScenarios) {
    expect(pack).toContain(`id: ${scene.id}`);
    expect(expected.entries[`supervisors/${scene.id}`]?.expect).toBe('green');
    const events: unknown[] = [];
    const result = await scene.run({
      seed: 1,
      universeRoot: root,
      recorder: { event: (name: string, data: unknown) => events.push({ name, data }) },
    } as never);
    expect(result).toEqual({ ok: true });
    expect(events.length).toBeGreaterThan(0); // 출처: #46911 — proof scene emits at least one verification event
  }
}, 60_000); // 출처: #46911 — DR ladder in-process run can exceed Bun's 5s default under load
