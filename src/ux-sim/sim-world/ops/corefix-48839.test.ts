import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { reapHands } from '../../../kit/stall-elan/hand-reap.js';
import { simWorldScenarios } from './corefix-48839.js';
import type { SimWorldScenarioContext } from '../types.js';

const roots: string[] = [];
const root = () => { const dir = mkdtempSync(join(tmpdir(), 'hand-merge-')); roots.push(dir); return dir; };
afterEach(() => { for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true }); });

test('RUN-DOCTOR regression scenario uses the real observe door', async () => {
  const universeRoot = root();
  const ctx = { universeRoot, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
}, 30000);

test('seen rows stay observations while failed replacement is retried and settled once', async () => {
  const dir = root(), home = join(dir, 'loop-agents/run-doctor');
  mkdirSync(home, { recursive: true });
  const at = Date.parse('2026-12-22T10:00:00Z');
  const log = join(home, 'hand-reap.jsonl');
  writeFileSync(log, [
    JSON.stringify({ seat: 'HAND-SEEN', address: 'seen', cells: ['one'], seen: at }),
    JSON.stringify({ seat: 'HAND-DEAD', address: 'dead', cells: [], since: at - 60_000, kind: 'session-dead', stopped: true, error: 'spawn failed' }),
  ].join('\n') + '\n');
  let calls = 0;
  const doors = { hub: dir, mail: [], paths: () => [], nudge: async () => {}, close: async () => {}, release: () => {}, post: () => 1,
    spawn: async () => { calls++; if (calls === 1) throw Error('still failed'); } };
  const card = loadCard('run-doctor');
  const run = (now: number) => withPolicies(card.policies, () => reapHands(dir, [], now, doors));
  const failed = await run(at);
  expect(failed.kpi.heal_success_ratio).toBe(0);
  expect(failed.kpi.stuck_hands_open).toBe(1);
  const healed = await run(at + 120_000);
  expect(healed.kpi.heal_success_ratio).toBe(1);
  expect(healed.kpi.stuck_hands_open).toBe(0);
  await run(at + 120_001);
  expect(calls).toBe(2);
  const rows = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  expect(rows.filter(row => row.seen !== undefined)).toHaveLength(1);
  expect(rows.at(-1)).toMatchObject({ seat: 'HAND-DEAD', healed: true, reaped: true });
});

test('a broken hand-reap log fails instead of returning a cached success', async () => {
  const dir = root(), home = join(dir, 'loop-agents/run-doctor');
  const at = Date.parse('2026-12-22T10:00:00Z');
  const doors = { hub: dir, mail: [], paths: () => [], nudge: async () => {}, close: async () => {}, release: () => {}, post: () => 1 };
  const card = loadCard('run-doctor');
  const run = () => withPolicies(card.policies, () => reapHands(dir, [], at, doors));
  await run();
  writeFileSync(join(home, 'hand-reap.jsonl'), '{broken\n');
  await expect(run()).rejects.toThrow('Invalid hand-reap log at line 1:');
});

test('an unreadable hand-reap log fails instead of returning a cached success', async () => {
  const dir = root(), home = join(dir, 'loop-agents/run-doctor');
  const at = Date.parse('2026-12-22T10:00:00Z');
  const doors = { hub: dir, mail: [], paths: () => [], nudge: async () => {}, close: async () => {}, release: () => {}, post: () => 1 };
  const card = loadCard('run-doctor');
  const run = () => withPolicies(card.policies, () => reapHands(dir, [], at, doors));
  await run();
  mkdirSync(join(home, 'hand-reap.jsonl'));
  await expect(run()).rejects.toThrow();
});

test('same-window checkpoint does not hide a pending replacement or count seen rows as episodes', async () => {
  const dir = root(), home = join(dir, 'loop-agents/run-doctor');
  const at = Date.parse('2026-12-22T10:00:00Z');
  let calls = 0;
  const doors = { hub: dir, mail: [], paths: () => [], nudge: async () => {}, close: async () => {}, release: () => {}, post: () => 1,
    spawn: async () => { calls++; } };
  const card = loadCard('run-doctor');
  const run = () => withPolicies(card.policies, () => reapHands(dir, [], at, doors));
  const empty = await run();
  expect(empty.kpi.heal_success_ratio).toBeNull();
  const log = join(home, 'hand-reap.jsonl');
  writeFileSync(log, [
    JSON.stringify({ seat: 'HAND-SEEN', address: 'node-a:seen', cells: ['one'], seen: at }),
    JSON.stringify({ seat: 'HAND-DEAD', address: 'node-b:dead', cells: [], since: at - 60_000, kind: 'session-dead', stopped: true, error: 'spawn failed' }),
  ].join('\n') + '\n');
  const healed = await run();
  expect(healed.kpi.heal_success_ratio).toBe(1);
  expect(healed.kpi.stuck_hands_open).toBe(0);
  expect(healed.managed.has('HAND-DEAD')).toBe(true);
  await run();
  expect(calls).toBe(1);
  const rows = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  expect(rows.filter(row => row.seen !== undefined)).toHaveLength(1);
  expect(rows.at(-1)).toMatchObject({ seat: 'HAND-DEAD', healed: true, reaped: true });
});
