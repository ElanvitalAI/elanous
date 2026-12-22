import { expect, test } from 'bun:test';
import { simWorldScenarios } from './GOAL-LAND-CHECK-MISSING-COMMIT-PROOF.js';
for (const s of simWorldScenarios) test(s.title, async () => expect(await s.run({} as never)).toEqual({ ok: true }), 60_000);
