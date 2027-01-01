import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import { runContradictionTick } from './review-contradiction-auto-overstrict.js';
import { loadInterRoundPolicy, triageRound } from '../../../kit/review-loop/inter-round.js';
import { loadReviewWaiverPolicy, pickRationale } from '../../../land-graph/review-waiver.js';

const round = (head: string, ...mustFix: string[]) => ({ head, reviewer: 'sim-reviewer', verdict: 'fail', mustFix });

test('opposite config key claims in non-adjacent rounds delegate immediately', () => {
  const result = triageRound({ pr: 45172, rounds: [
    round('a', 'Keep `config.key` in the configuration'),
    round('b', 'Fix the unrelated rendering defect'),
    round('c', 'Delete `config.key` from the configuration'),
  ] }, loadInterRoundPolicy(), new Date('2026-12-11T00:00:00Z'));
  expect(result?.verdict).toBe('delegate');
  expect(result?.findings[0]?.class).toBe('over-strict');
});

test('unrelated, repeated, same-round and missing history keep existing outcomes', () => {
  const p = loadInterRoundPolicy();
  const judge = (rounds: ReturnType<typeof round>[]) => triageRound({ pr: 45172, rounds }, p, new Date('2026-12-11T00:00:00Z'));
  expect(judge([])).toBeNull();
  const first = judge([round('a', 'Keep `config.key` in the configuration')]);
  expect(first?.verdict).toBe('continue');
  expect(first?.findings[0]?.class).toBe('core');
  expect(first?.facts.repeated).toBe(0);
  expect(judge([round('a', 'Keep `config.key` in the configuration'), round('b', 'Keep `config.key` in the configuration')])?.verdict).toBe('continue');
  expect(judge([round('a', 'Keep `other.key` in the configuration'), round('b', 'Delete `config.key` from the configuration')])?.verdict).toBe('continue');
  expect(judge([round('a', 'another finding'), round('b', 'Keep `config.key` in the configuration', 'Delete `config.key` from the configuration')])?.verdict).toBe('continue');
  expect(judge([round('a', 'Keep `config.key` in the configuration'), round('b', 'Do not delete `config.key` from the configuration')])?.verdict).toBe('continue');
});

test('security4 in either claim cannot be automatically relaxed', () => {
  const p = loadInterRoundPolicy();
  const now = new Date('2026-12-11T00:00:00Z');
  const verdict = (a: string, b: string) => triageRound({ pr: 45172, rounds: [round('a', a), round('b', b)] }, p, now);
  expect(verdict('Keep `config.key` in the configuration', 'Delete `config.key` from the configuration; auth bypass')?.verdict).toBe('security-only');
  expect(verdict('Keep `config.key` in the configuration; auth bypass', 'Delete `config.key` from the configuration')?.verdict).toBe('continue');
});

test('scene runs through the isolated tree CLI', async () => {
  const configDir = mkdtempSync(join(tmpdir(), 'review-contradiction-cli-'));
  try {
    const result = await simCli(['sim', 'run', 'supervisors/REVIEW-CONTRADICTION-AUTO-OVERSTRICT', '--seeds', '3', '--engine', 'legacy', '--config-dir', configDir], { mode: 'spawn', allowPaths: [['sim', 'run']], timeoutMs: 90000, configRoot: configDir });
    expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(result.stdout).toContain('GREEN supervisors:supervisors/REVIEW-CONTRADICTION-AUTO-OVERSTRICT');
  } finally { rmSync(configDir, { recursive: true, force: true }); }
}, 120000);

test('opposite card placement is detected across non-adjacent rounds', () => {
  const result = triageRound({ pr: 45141, rounds: [
    round('a', 'Place `shell.key.card` above the toolbar'),
    round('b', 'Fix the unrelated rendering defect'),
    round('c', 'Place `shell.key.card` below the toolbar'),
  ] }, loadInterRoundPolicy(), new Date('2026-12-11T00:00:00Z'));
  expect(result?.verdict).toBe('delegate');
  expect(result?.why).toContain('r1 #1');
  expect(result?.why).toContain('r3 #1');
});

test('the real waiver tick processes saved contradictory findings on this head', async () => {
  const result = await runContradictionTick();
  expect(result.waived, result.detail).toBe(1);
  expect(result.comment).toContain('r1 #1');
  expect(result.ledger).toBe(1);
  const policy = loadReviewWaiverPolicy();
  const comments = [{ at: '2026-12-11T00:03:00Z', author: 'joosung80', text: result.comment }];
  expect(pickRationale(comments, '2026-12-11T00:02:00Z', policy, 'b'.repeat(40))?.text).toBe(result.comment);
  expect(pickRationale(comments, '2026-12-11T00:02:00Z', policy, 'c'.repeat(40))).toBeNull();
  expect(pickRationale(comments, '2026-12-11T00:02:01Z', policy, 'b'.repeat(40))).toBeNull();
}, 120000);

test('different configuration contexts are not opposite claims', () => {
  const result = triageRound({ pr: 45172, rounds: [
    round('a', 'Keep `config.key` in the old configuration'),
    round('b', 'Delete `config.key` from the new configuration'),
  ] }, loadInterRoundPolicy(), new Date('2026-12-11T00:00:00Z'));
  expect(result?.verdict).toBe('continue');
});

test('reversed subject and reference are not treated as opposite positions', () => {
  const result = triageRound({ pr: 45141, rounds: [
    round('a', 'Place `shell.key.card` above toolbar'),
    round('b', 'Place toolbar below `shell.key.card`'),
  ] }, loadInterRoundPolicy(), new Date('2026-12-11T00:00:00Z'));
  expect(result?.verdict).toBe('continue');
});
