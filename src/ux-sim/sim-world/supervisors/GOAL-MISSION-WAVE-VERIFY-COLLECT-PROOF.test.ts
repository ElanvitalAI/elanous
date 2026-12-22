import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { parseMissionResult, parseMissionHarvestPolicy, missionHarvestPolicyPath } from '../../../kit/fleet-conductor/mission-harvest.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-MISSION-WAVE-VERIFY-COLLECT-PROOF.js';

test('live harvest node verifies and collects synthetic missions', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'wave-collect-'));
  try {
    const ctx = { universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('RESULT parser rejects ambiguity, invalid PRs, malformed heads and another goal', () => {
  for (const text of ['RESULT: X pr=0 head=abcdef0', 'RESULT: X pr=1 head=oops',
    'RESULT: Y already-done', 'RESULT: X blocked=', 'RESULT: X already-done\nRESULT: X already-done',
    'RESULT: X pr=99999999999999999999 head=abcdef0']) {
    expect(parseMissionResult(text, 'X')?.kind).toBe('invalid');
  }
  expect(parseMissionResult('No structured result', 'X')).toBeNull();
  expect(parseMissionResult('RESULT: X blocked=approval?', 'X')).toEqual({ kind: 'blocked', reason: 'approval?' });
  expect(parseMissionResult('RESULT: X pr=42 head=abcdef0', 'X')).toEqual({ kind: 'pr', pr: 42, head: 'abcdef0' });
});

test('verification deadline is policy-owned and clamped on read', () => {
  const doc = parse(readFileSync(missionHarvestPolicyPath(), 'utf8'));
  expect(parseMissionHarvestPolicy({ ...doc, verify_minutes: 999 }).verifyMinutes).toBe(30);
  expect(() => parseMissionHarvestPolicy({ ...doc, verify_minutes: NaN })).toThrow();
});
