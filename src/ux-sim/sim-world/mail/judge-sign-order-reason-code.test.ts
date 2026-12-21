import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyState } from '../../../judge-butler/memory.js';
import { countRefusal, refusalCode, registerUpstream } from '../../../kit/judge-standards/sign-orders.js';
import { loadJudgeStandards } from '../../../kit/judge-standards/index.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './judge-sign-order-reason-code.js';

test('mail/JUDGE-SIGN-ORDER-REASON-CODE', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'judge-orders-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot } as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);

test('unmapped refusals count as other, expire, and retry a failed checklist write', () => {
  const policy = loadJudgeStandards().signRefusal!;
  const state = emptyState();
  state.version = '9.9.9';
  const code = refusalCode(policy, 'unexpected write fault');
  expect(code).toBe('other');
  const opened: string[] = [];
  const add = (_version: string, reason: string) => { opened.push(reason); return 'UP'; };
  const now = policy.windowMs + 1;
  countRefusal(state, policy, code, 'OLD', 0);
  countRefusal(state, policy, code, 'A', now);
  countRefusal(state, policy, code, 'B', now);
  registerUpstream(state, policy, now, add);
  expect(opened).toEqual([]);
  countRefusal(state, policy, code, 'C', now);
  registerUpstream(state, policy, now, () => { throw new Error('busy'); });
  expect(state.refusalWindows?.other?.error).toContain('busy');
  registerUpstream(state, policy, now, add);
  registerUpstream(state, policy, now, add);
  expect(opened).toEqual(['other']);
});
