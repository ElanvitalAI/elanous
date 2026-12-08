import { expect, test } from 'bun:test';
import { simWorldScenarios } from './m4-reserved-facts.js';

const ctx = () => ({ recorder: { event: () => {} } }) as never;
for (const scene of simWorldScenarios) {
  test(`${scene.id}: ${scene.title}`, async () => {
    expect(await scene.run(ctx())).toEqual({ ok: true });
  });
}
