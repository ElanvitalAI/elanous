import { expect, test } from 'bun:test';
import { simWorldScenarios } from './INSTALLED-BUILD-RUN-IS-EVIDENCE.js';
import type { SimWorldScenarioContext } from '../types.js';

test('INSTALLED-BUILD-RUN-IS-EVIDENCE', async () => {
  expect(await simWorldScenarios[0]!.run({ universeRoot: `/tmp/installed-build-evidence-${Date.now()}`, recorder: { event() {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
}, 60_000);
