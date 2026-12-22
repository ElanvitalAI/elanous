import { expect, test } from 'bun:test';
import { simWorldScenarios } from './browser-selector-fallback-v2.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  expect(await scene.run({ recorder: { event() {} } } as never)).toEqual({ ok: true });
});
