// SUPPLY-LIVE-FILES-DONE-HOLD — a done conductor row holds its files only while its PR is open (12-12: done rows held forever)
import { expect, test } from 'bun:test';
import { heldFiles, loadRefillPolicy } from './index.js';

const policy = loadRefillPolicy();
const NOW = Date.parse('2026-12-12T15:00:00Z');
const goals = {
  OLD: { status: 'done', files: ['src/a.ts'], pr: 101 },        // PR merged/closed — not in the open snapshot
  OPEN: { status: 'done', files: ['src/b.ts'], pr: 102, at: '2026-12-12T09:00:00Z' },   // PR still open · 6 h old
  STUCK: { status: 'done', files: ['src/f.ts'], pr: 103, at: '2026-12-11T11:00:00Z' },  // PR open 28 h — past files_held_done_max_h
  NOPR: { status: 'done', files: ['src/e.ts'] },                // completed without a PR
  RUN: { status: 'placed', files: ['src/c.ts'] },
  CARD: { status: 'carded', files: ['src/d.ts'] },
};

test('policy holds files for in-flight rows and open-PR done rows only', () => {
  expect(policy.files_held_statuses).toEqual(['routed', 'written', 'verified', 'placed', 'running']);
  expect(policy.files_held_done_while_pr_open).toBe(true);
  expect(policy.files_held_done_max_h).toBe(12);
  expect(heldFiles(goals, policy, new Set([102, 103]), NOW).sort()).toEqual(['src/b.ts', 'src/c.ts']);
});

test('files_held_done_max_h boundary: an open-PR done row holds just under 12 h · released at exactly 12 h', () => {
  const row = (at: string) => ({ R: { status: 'done', files: ['src/g.ts'], pr: 7, at } });
  expect(heldFiles(row('2026-12-12T03:00:01Z'), policy, new Set([7]), NOW)).toEqual(['src/g.ts']);
  expect(heldFiles(row('2026-12-12T03:00:00Z'), policy, new Set([7]), NOW)).toEqual([]);
});

test('open-PR snapshot unreadable → every done row holds (never «nothing open»)', () => {
  expect(heldFiles(goals, policy, null, NOW).sort()).toEqual(['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/e.ts']);
});

test('keys absent → the old rule (goal_status_live · done held forever)', () => {
  const old = { goal_status_live: policy.goal_status_live };
  expect(heldFiles(goals, old, new Set(), NOW).sort()).toEqual(['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/e.ts', 'src/f.ts']);
});

test('a bad files_held_statuses is a policy error', () => {
  const raw = require('node:fs').readFileSync(new URL('../../../graphs/policies/supply-refill.yaml', import.meta.url), 'utf8') as string;
  expect(() => loadRefillPolicy(raw.replace('files_held_done_while_pr_open: true', 'files_held_done_while_pr_open: yes-please'))).toThrow(/files_held/u);
});
