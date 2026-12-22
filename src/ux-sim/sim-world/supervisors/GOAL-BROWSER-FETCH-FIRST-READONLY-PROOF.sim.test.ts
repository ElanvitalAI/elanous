import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-BROWSER-FETCH-FIRST-READONLY-PROOF.js';

for (const scene of simWorldScenarios) {
  test(scene.title, async () => {
    const context = { recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await scene.run(context)).toEqual({ ok: true });
  });
}
