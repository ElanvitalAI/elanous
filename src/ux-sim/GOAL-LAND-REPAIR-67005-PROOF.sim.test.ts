import { expect, test } from 'bun:test';
import { simWorldScenarios } from './sim-world/supervisors/goal-land-repair-67005-proof';

test('a refused save keeps the draft and explains the state lines', async () => {
  expect(simWorldScenarios.map((scene) => scene.id)).toEqual(['GOAL-LAND-REPAIR-67005-PROOF']);
  const events: unknown[] = [];
  const result = await simWorldScenarios[0]!.run({
    universeRoot: process.cwd(), seed: 1,
    recorder: { event: (name: string, data: unknown) => { events.push({ name, data }); } },
  } as Parameters<typeof simWorldScenarios[0]['run']>[0]);
  expect(result.ok).toBe(true);
  expect(events).toEqual([{ name: 'refused-save', data: {
    requests: ['GET', 'PUT'], message: 'The lines at the top of this file cannot be read, so it was not saved. Your text is still here.', text: 'Edited', dirty: true,
  } }]);
});
