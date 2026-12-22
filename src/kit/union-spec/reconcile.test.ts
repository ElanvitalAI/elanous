import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { controllerScene, simWorldScenarios } from '../../ux-sim/sim-world/supervisors/GOAL-UNION-CONTROLLER-RECONCILE-PROOF.js';

for (const event of ['happy', 'loss', 'pace', 'cost', 'lease', 'promotion', 'cancel', 'owner', 'restart', 'missing-ref', 'wall'] as const)
  test('Union reconcile ' + event, async () => expect(await controllerScene(event)).toEqual({ ok: true }));

test('Union tick scenes are pinned', () => {
  const rows = JSON.parse(readFileSync(new URL('../../ux-sim/worlds/expect/supervisors/GOAL-UNION-CONTROLLER-RECONCILE-PROOF.json', import.meta.url), 'utf8')).entries;
  for (const s of simWorldScenarios) expect(rows['supervisors/' + s.id]?.expect).toBe('green');
});
