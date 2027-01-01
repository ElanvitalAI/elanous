import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyState } from '../../../judge-butler/memory.js';
import { countRefusal, refusalCode, repeatedRefusals } from '../../../kit/judge-standards/sign-orders.js';
import { loadJudgeStandards } from '../../../kit/judge-standards/index.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './judge-sign-order-reason-code.js';

test('mail/JUDGE-SIGN-ORDER-REASON-CODE', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'judge-orders-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot } as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);

test('unmapped refusals count as other and expire; fewer than the limit are not told', () => {
  const policy = loadJudgeStandards().signRefusal!;
  const state = emptyState();
  const code = refusalCode(policy, 'unexpected write fault');
  expect(code).toBe('other');
  const now = policy.windowMs + 1;
  countRefusal(state, policy, code, 'OLD', 0);
  countRefusal(state, policy, code, 'A', now);
  countRefusal(state, policy, code, 'B', now);
  expect(repeatedRefusals(state, policy, now)).toEqual({});
  countRefusal(state, policy, code, 'C', now);
  countRefusal(state, policy, code, 'D', now);
  expect(repeatedRefusals(state, policy, now)).toEqual({ other: { count: 4, cell: 'D' } });
  expect(repeatedRefusals(state, policy, now + policy.windowMs + 1)).toEqual({});
});
