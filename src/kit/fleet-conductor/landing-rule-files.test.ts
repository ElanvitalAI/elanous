// LANDING-RULE-FILES-EXIST — 12-28: the list named `review-hold.yaml`; the file is `land-review-hold.yaml`, so a repair could rewrite it,
// and the desktop app was refused because it named a file that does not exist.
import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from '../../ux-sim/sim-world/supervisors/case-repair-ea86b739-5347-1-rest-w1.js';
import { runtimeRoot } from '../../instance/cli-bin.js';
import { simWorldScenarios as repair61282 } from '../../ux-sim/sim-world/supervisors/goal-land-repair-61282-proof.js';
import { simWorldScenarios as causeElsewhereB21c1b1aa1 } from '../../ux-sim/sim-world/supervisors/cause-elsewhere-b21c1b1aa1.js';
import { LANDING_RULE, LANDING_RULE_PATHS, refusalOf } from './light-repair.js';

test('a repair released from a same-failure wait hears the current head refusal', () => {
  const seen: string[] = [];
  const d = { ports: { repairWhy: () => 'old failure', repairHeadWhy: (_pr: number, head: string) => { seen.push(head); return 'new failure'; } } };
  const row = { id: 'LAND-REPAIR-42', wait: { code: 'same-failure' }, ownPrRefused: 'old failure' };
  const target = { pr: 42, head: 'b'.repeat(40), branch: 'fleet/example' };
  expect(refusalOf(d as never, row as never, target as never)).toBe('new failure');
  expect(seen).toEqual(['b'.repeat(40)]);
  expect(refusalOf({ ports: { repairHeadWhy: () => null } } as never, row as never, target as never)).toBeNull();
  expect(refusalOf({ ports: { repairHeadWhy: () => { throw new Error('unreadable'); } } } as never, row as never, target as never)).toBeNull();
});

test('every policy of landing that a repair may not rewrite is a file of this repository, and both lists know it', () => {
  expect(LANDING_RULE_PATHS.filter(path => path.endsWith('.yaml') && !existsSync(join(runtimeRoot(), path)))).toEqual([]);
  expect(LANDING_RULE_PATHS.filter(path => !LANDING_RULE.test(path))).toEqual([]);
  expect(LANDING_RULE_PATHS).toContain('graphs/policies/land-review-hold.yaml');
});

test('unreadable HQ lane holds repair without push or placement', async () => {
  const root = mkdtempSync(join(tmpdir(), 'unreadable-lane-'));
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot: root, recorder: { event() {} } } as any);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('unreadable lane and release protection work together', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-61282-'));
  try {
    const result = await repair61282[0]!.run({ universeRoot: root, recorder: { event() {} } } as any);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('heavy-repair routing never permits light placement or clears L3', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cause-elsewhere-b21c1b1aa1-'));
  try {
    const result = await causeElsewhereB21c1b1aa1[0]!.run({ universeRoot: root, recorder: { event() {} } } as any);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);
