import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './office-helpdesk-uac.js';
for (const scenario of simWorldScenarios) test(scenario.id, async () => {
  const result = await scenario.run({ recorder: { event() {} } } as unknown as SimWorldScenarioContext);
  expect(result).toEqual({ ok: true });
});
