import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-SPOT-RELAY-KIT-PROOF.js';

test('supervisors/GOAL-SPOT-RELAY-KIT-PROOF', async () => {
  const ctx = { recorder: { event() {} }, universeRoot: mkdtempSync(join(tmpdir(), 'relay-kit-')) } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
}, 60_000); // 출처: spot 가상 클라우드 세 번 onboarding (guardian-spot-workers 장면 한 판 ≈ 수 초)
