// CODEX-RUN-LEAVES-BEFORE-CREDITS — the edges of supervisors/GOAL-CODEX-RUN-LEAVES-BEFORE-CREDITS-PROOF (the same host, runner and stand-in CLI).
import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codexJob } from '../ux-sim/sim-world/supervisors/GOAL-CODEX-RUN-LEAVES-BEFORE-CREDITS-PROOF.js';
import { sessionUsedPercent, watchCodexLine } from './codex-line-stop.js';

// a rate row in the shape codex-cli 0.173+ writes it (12-23, read from a real session; the numbers are made up)
const REAL_ROW = JSON.stringify({ timestamp: '2026-12-22T22:00:00.000Z', ordinal: 16, type: 'event_msg', payload: { type: 'token_count',
  info: { total_token_usage: { input_tokens: 24234, output_tokens: 5, total_tokens: 24239 }, model_context_window: 475000 },
  rate_limits: { limit_id: 'codex', limit_name: null, primary: { used_percent: 96.0, window_minutes: 10080, resets_at: 1798322345 }, secondary: null,
    credits: { has_credits: true, unlimited: false, balance: '0' }, individual_limit: null, spend_control_reached: null, plan_type: 'pro', rate_limit_reached_type: null } } });

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const job = (use: Record<string, number[]>, pinnedHome = false) => { const root = mkdtempSync(join(tmpdir(), 'line-stop-')); roots.push(root); return codexJob(root, use, undefined, pinnedHome); };

test('the job stops at its account\'s line and goes on in the same folder on another account', async () => {
  const j = await job({ team: [90, 96, 97, 98], third: [70, 71] });
  expect(j.ran).toEqual(['team', 'third']);
  expect(j.log).toEqual(['team 90', 'team 96', 'third 70', 'third 71']); // no step after the line
  expect(j.result.code).toBe(0);
  expect(j.prompt('team')).not.toContain('Another worker began');
  expect(j.prompt('third')).toContain('Another worker began this task in this folder');
  expect(j.prompt('third')).toContain('THE TASK');
  expect(j.left).toHaveLength(1);
  expect(j.record).toMatchObject({ account: 'third', codexAccount: { requested: 'team', used: 'third' }, session: { id: 'session-third', account: 'third' } });
}, 20_000);

test('no other account may take it: it ends with the reason — the account with paid credits is not used', async () => {
  const j = await job({ team: [96, 97], default: [1] });
  expect(j.ran).toEqual(['team']);
  expect(j.result.code).toBe(1);
  expect(j.result.stderr).toContain('account-at-line: team is at 96% (line 95%)');
  expect(j.result.stderr).toContain('no other account took it');
}, 20_000);

test('both accounts reach their line: two starts, then the reason · under the line nothing is touched', async () => {
  const both = await job({ team: [95], third: [95] });
  expect([both.ran, both.result.code]).toEqual([['team', 'third'], 1]);
  const calm = await job({ team: [94, 94.9], third: [1] });
  expect([calm.ran, calm.result.code, calm.left]).toEqual([['team'], 0, []]);
}, 20_000);

test('a worker that was started with the first account\'s home (a parent\'s pin) still leaves it', async () => {
  const j = await job({ team: [96], third: [70] }, true);
  expect([j.ran, j.result.code]).toEqual([['team', 'third'], 0]);
}, 20_000);

test('a continued job is watched although the CLI names no session', () => {
  const home = mkdtempSync(join(tmpdir(), 'line-resume-')); roots.push(home);
  mkdirSync(join(home, 'sessions'));
  writeFileSync(join(home, 'sessions', 'rollout-s-old.jsonl'), REAL_ROW + '\n');
  let stopped = 0;
  const step = JSON.stringify({ type: 'item.completed' });
  watchCodexLine('team', home, 95, null, () => { stopped++; }).line(step);
  expect(stopped).toBe(0);
  const watch = watchCodexLine('team', home, 95, 's-old', () => { stopped++; });
  watch.line(step); watch.line(step);
  expect([stopped, watch.hit?.usedPercent]).toEqual([1, 96]);
}, 20_000);

test('the last report counts, the fuller window of the two, and a cut row is passed over', () => {
  const root = mkdtempSync(join(tmpdir(), 'line-read-')); roots.push(root);
  const row = (p: number, s: number | null) => JSON.stringify({ payload: { rate_limits: { primary: { used_percent: p }, secondary: s === null ? null : { used_percent: s } } } });
  const f = join(root, 's.jsonl');
  writeFileSync(f, `${row(99, null)}\n${row(40, 96)}\n${'x'.repeat(400_000)}\n{"rate_limits" cut\n`);
  expect(sessionUsedPercent(f)).toBeNull(); // out of the window that is read: unknown, never a guess
  writeFileSync(f, `${row(99, null)}\n${row(40, 96)}\n{"rate_limits" cut\n`);
  expect(sessionUsedPercent(f)).toBe(96);
  expect(sessionUsedPercent(join(root, 'none'))).toBeNull();
});
