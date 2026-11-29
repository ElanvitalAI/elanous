// WORK-NEXT-AFTER-CUT — the working-version resolver. Expectations are independent literals (rule 11).
import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { liveCutEvidence, resolveWorkingVersion, type CutEvidence } from './working-version.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = (p: string): string => { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d; };

// 11-29 shape: 0.3.39 cut 2026-11-28T19:00Z (04:00 KST) · publish 21:00Z · 0.3.40 / 0.4.1 follow.
const SCHEDULES = [
  { version: '0.4.1', cutAt: '2026-11-30T19:00:00.000Z' },
  { version: '0.3.9', cutAt: '2026-11-10T19:30:00.000Z' },
  { version: '0.3.39', cutAt: '2026-11-28T19:00:00.000Z' },
  { version: '0.3.40', cutAt: '2026-11-29T19:00:00.000Z' },
];
const AT_0515_KST = Date.parse('2026-11-28T20:15:00.000Z');
const AT_0300_KST = Date.parse('2026-11-28T18:00:00.000Z');
const cutOf = (done: readonly string[], kind: CutEvidence = 'cut.json') => (v: string): CutEvidence | null => (done.includes(v) ? kind : null);

test('after the cut (cutAt passed ⊕ cut.json), board not flipped → the next scheduled version', () => {
  const w = resolveWorkingVersion('0.3.39', { nowMs: AT_0515_KST, schedules: SCHEDULES, cutEvidence: cutOf(['0.3.39']) });
  expect(w.version).toBe('0.3.40');
  expect(w.board).toBe('0.3.39');
  expect(w.reason).toBe('cut-done');
  expect(w.passed).toEqual([{ version: '0.3.39', cutAt: '2026-11-28T19:00:00.000Z', evidence: 'cut.json' }]);
  expect(w.line).toBe('working version 0.3.40 — board 0.3.39: 0.3.39 cut done (cutAt 2026-11-28T19:00:00.000Z passed · cut.json) → next scheduled 0.3.40 (the board flips at publish)');
});

test('before the cut → the current board', () => {
  const w = resolveWorkingVersion('0.3.39', { nowMs: AT_0300_KST, schedules: SCHEDULES, cutEvidence: cutOf(['0.3.39']) });
  expect([w.version, w.reason, w.passed.length]).toEqual(['0.3.39', 'board', 0]);
  expect(w.line).toBe('working version 0.3.39 — board 0.3.39 (its cut is not done)');
});

test('cutAt passed but the cut did not happen (no cut.json, no release branch) → the current board', () => {
  const w = resolveWorkingVersion('0.3.39', { nowMs: AT_0515_KST, schedules: SCHEDULES, cutEvidence: cutOf([]) });
  expect([w.version, w.reason]).toEqual(['0.3.39', 'board']);
});

test('a release branch is cut evidence too', () => {
  const w = resolveWorkingVersion('0.3.39', { nowMs: AT_0515_KST, schedules: SCHEDULES, cutEvidence: cutOf(['0.3.39'], 'release-branch') });
  expect([w.version, w.reason, w.passed[0]!.evidence]).toEqual(['0.3.40', 'cut-done', 'release-branch']);
});

test('0.3.40 → 0.4.1 from the schedule order (not +1) · the -dev suffix of a package board is dropped', () => {
  const now = Date.parse('2026-11-29T20:00:00.000Z');
  const w = resolveWorkingVersion('0.3.40-dev.0', { nowMs: now, schedules: SCHEDULES, cutEvidence: cutOf(['0.3.40']) });
  expect([w.version, w.board, w.reason]).toEqual(['0.4.1', '0.3.40', 'cut-done']);
});

test('numeric order: 0.3.9 is not after 0.3.39 · 0.3.100 is after 0.3.99', () => {
  const rows = [{ version: '0.3.100', cutAt: '2026-12-01T19:00:00.000Z' }, { version: '0.3.99', cutAt: '2026-11-28T19:00:00.000Z' }, { version: '0.3.9', cutAt: '2026-11-20T19:00:00.000Z' }];
  expect(resolveWorkingVersion('0.3.99', { nowMs: AT_0515_KST, schedules: rows, cutEvidence: cutOf(['0.3.99']) }).version).toBe('0.3.100');
});

test('a board flip after the stalled publish moves past two done cuts, one step per done cut', () => {
  const now = Date.parse('2026-11-29T20:00:00.000Z');
  const w = resolveWorkingVersion('0.3.39', { nowMs: now, schedules: SCHEDULES, cutEvidence: cutOf(['0.3.39', '0.3.40']) });
  expect([w.version, w.reason, w.passed.map((p) => p.version)]).toEqual(['0.4.1', 'cut-done', ['0.3.39', '0.3.40']]);
});

test('cut done but nothing scheduled after it → stays on the board (cut-done-no-next)', () => {
  const now = Date.parse('2026-12-01T20:00:00.000Z');
  const w = resolveWorkingVersion('0.4.1', { nowMs: now, schedules: SCHEDULES, cutEvidence: cutOf(['0.4.1']) });
  expect([w.version, w.reason]).toEqual(['0.4.1', 'cut-done-no-next']);
  expect(w.line).toBe('working version 0.4.1 — board 0.4.1: 0.4.1 cut done (cutAt 2026-11-30T19:00:00.000Z passed · cut.json) · no later version scheduled (stays on the board)');
});

test('no schedule row · unreadable cutAt · a throwing cut fact → the current board', () => {
  expect(resolveWorkingVersion('0.3.39', { nowMs: AT_0515_KST, schedules: [], cutEvidence: cutOf(['0.3.39']) }).version).toBe('0.3.39');
  expect(resolveWorkingVersion('0.3.39', { nowMs: AT_0515_KST, schedules: [{ version: '0.3.39', cutAt: 'soon' }, { version: '0.3.40', cutAt: '2026-11-29T19:00:00.000Z' }], cutEvidence: cutOf(['0.3.39']) }).version).toBe('0.3.39');
  expect(resolveWorkingVersion('0.3.39', { nowMs: AT_0515_KST, schedules: SCHEDULES, cutEvidence: () => { throw new Error('EIO'); } }).version).toBe('0.3.39');
});

test('after publish the board flipped to 0.3.40 (its cut in the future) → 0.3.40, reason board', () => {
  const w = resolveWorkingVersion('0.3.40', { nowMs: Date.parse('2026-11-28T21:30:00.000Z'), schedules: SCHEDULES, cutEvidence: cutOf(['0.3.39']) });
  expect([w.version, w.reason]).toEqual(['0.3.40', 'board']);
});

test('liveCutEvidence: cut.json under any given root · else a local release/<v> ref · else null', () => {
  const a = tmp('wv-a-'); const b = tmp('wv-b-');
  mkdirSync(join(b, 'release', '0.3.39'), { recursive: true });
  writeFileSync(join(b, 'release', '0.3.39', 'cut.json'), '{"sha":"e46431d"}\n');
  expect(liveCutEvidence('0.3.39', { roots: [a, b], repo: null })).toBe('cut.json');
  expect(liveCutEvidence('0.3.40', { roots: [a, b], repo: null })).toBe(null);
  expect(liveCutEvidence('not-a-version', { roots: [a, b], repo: null })).toBe(null);
  const repo = tmp('wv-repo-');
  const git = (...args: string[]) => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
  git('init', '-q'); git('-c', 'user.email=sim@example.invalid', '-c', 'user.name=sim', 'commit', '-q', '--allow-empty', '-m', 'root');
  expect(liveCutEvidence('0.3.40', { roots: [a], repo })).toBe(null);
  git('branch', 'release/0.3.40');
  expect(liveCutEvidence('0.3.40', { roots: [a], repo })).toBe('release-branch');
  expect(liveCutEvidence('0.3.40', { roots: [a], repo: join(repo, 'missing') })).toBe(null);
});
