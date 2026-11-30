// HUMAN-INPUT-FIRST PR-B (대표 11-30 11:5x) — the waiting person row is bright (never dim) and says how long it waited;
// a person line stuck behind an automatic turn makes that turn yield after the policy's seconds.
// Expectations are literals (rule 11).
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { oldestWaitSeconds, personYieldDue, readHumanInputFirstPolicy } from './human-input-first.js';
import { paintQueueWaitRow, queueWaitRows, type QueuePanelItem } from './input/queue-panel.js';
import chalk from 'chalk';
import { C } from '../tui.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const person = (id: string, seq: number, enqueuedAt: number, text: string): QueuePanelItem => ({
  id, seq, kind: 'user', delivery: 'queue', mode: 'chat', status: 'queued', text, enqueuedAt,
});

test('while a turn runs the head row says how long the oldest person line waited, where it joins, and the interrupt key', () => {
  const rows = queueWaitRows([person('q1', 1, 10_000, '첫 질문'), person('q2', 2, 40_000, '둘째 질문')], false, 37);
  expect(rows).toEqual([
    '사람 대기 2개 · 37s · 다음 도구 경계에서 합류 · Ctrl+Enter 지금 끼어들기',
    '대기 1/2 · 나: 첫 질문',
    '대기 2/2 · 나: 둘째 질문',
  ]);
  expect(oldestWaitSeconds([{ enqueuedAt: 10_000 }, { enqueuedAt: 40_000 }], 47_900)).toBe(37);
  expect(oldestWaitSeconds([], 47_900)).toBe(null);
});

test('a waiting person row is painted bright — no dim attribute and not the dim surface colour (render)', () => {
  const prior = chalk.level;
  chalk.level = 3;
  try {
    const dimOpen = C.dim('x').split('x')[0]!;
    expect(dimOpen.startsWith('\x1b[')).toBe(true); // the dim token really paints once colour is on
    for (const row of ['사람 대기 1개 · 4s · 다음 도구 경계에서 합류 · Ctrl+Enter 지금 끼어들기', '대기 1/1 · 나: 지금 답해 주세요']) {
      const painted = paintQueueWaitRow(row);
      expect(painted).toContain(row);
      expect(painted).not.toContain(dimOpen); // not the faint «dim» surface token
      expect(painted).not.toContain('\x1b[2m'); // no SGR dim attribute
      expect(painted).toMatch(/\x1b\[(?:3[0-7]|9[0-7]|38;5;\d{1,3}|38;2;\d{1,3};\d{1,3};\d{1,3})m/); // a real foreground colour run (any colour level)
    }
  } finally {
    chalk.level = prior;
  }
});

test('auto turn yields once a person line waited yieldAfterMs; person turns and fresh lines do not', () => {
  const waiting = [{ id: 'q1', enqueuedAt: 1_000 }, { id: 'q2', enqueuedAt: 15_000 }];
  // 20 s after the first line, behind an automatic turn → both waiting lines go together
  expect(personYieldDue({ autoTurnRunning: true, waiting, urgentIds: new Set(), now: 21_000, yieldAfterMs: 20_000 })).toEqual(['q1', 'q2']);
  // not yet
  expect(personYieldDue({ autoTurnRunning: true, waiting, urgentIds: new Set(), now: 20_999, yieldAfterMs: 20_000 })).toEqual([]);
  // a person's own turn never yields
  expect(personYieldDue({ autoTurnRunning: false, waiting, urgentIds: new Set(), now: 99_000, yieldAfterMs: 20_000 })).toEqual([]);
  // already sent as an urgent steer → not again
  expect(personYieldDue({ autoTurnRunning: true, waiting, urgentIds: new Set(['q1', 'q2']), now: 99_000, yieldAfterMs: 20_000 })).toEqual([]);
  // no policy value → no automatic yield
  expect(personYieldDue({ autoTurnRunning: true, waiting, urgentIds: new Set(), now: 99_000, yieldAfterMs: null })).toEqual([]);
});

test('yieldAfterSeconds comes from the policy YAML; absent or malformed = no automatic yield', () => {
  const root = mkdtempSync(join(tmpdir(), 'human-first-yield-'));
  dirs.push(root);
  const good = join(root, 'good.yaml');
  writeFileSync(good, 'version: 1\nbootGuardSeconds: 20\nyieldAfterSeconds: 12\n');
  expect(readHumanInputFirstPolicy(good)).toEqual({ bootGuardMs: 20_000, yieldAfterMs: 12_000 });
  const none = join(root, 'none.yaml');
  writeFileSync(none, 'version: 1\nbootGuardSeconds: 20\n');
  expect(readHumanInputFirstPolicy(none).yieldAfterMs).toBe(null);
  const bad = join(root, 'bad.yaml');
  writeFileSync(bad, 'version: 1\nyieldAfterSeconds: -3\n');
  expect(readHumanInputFirstPolicy(bad).yieldAfterMs).toBe(null);
});
