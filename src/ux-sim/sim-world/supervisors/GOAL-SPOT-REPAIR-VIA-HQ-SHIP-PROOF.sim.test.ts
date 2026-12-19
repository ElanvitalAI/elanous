import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-SPOT-REPAIR-VIA-HQ-SHIP-PROOF.js';

test('supervisors/GOAL-SPOT-REPAIR-VIA-HQ-SHIP-PROOF', async () => {
  const ctx = { recorder: { event() {} } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
}, 60_000); // 출처: #46570 origin/main 기준 로컬 git·캡슐 두 회 실행 제한
