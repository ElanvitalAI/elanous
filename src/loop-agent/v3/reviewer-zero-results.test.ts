import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agentHome } from '../memory.js';
import { liveReviewIo } from '../../kit/stage-ledger/review-live.js';
import { assignReview, recordReviewResult, requestReview, startReviewRun } from '../../kit/stage-ledger/review.js';
import { observeReviewerZeroResults } from './reviewer-zero-results.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function world() {
  const root = mkdtempSync(join(tmpdir(), 'review-zero-test-')); roots.push(root);
  const home = agentHome(root, 'review-loop');
  const io = liveReviewIo(root)!;
  const t0 = new Date('2026-12-21T00:00:00Z');
  const entry = { pr: 10, head: 'a'.repeat(40), actor: 'REVIEW', via: 'review-loop' as const };
  expect(requestReview(io, entry, t0).ok).toBe(true);
  expect(assignReview(io, { ...entry, reviewer: 'claude-acp', slotToken: null }, t0).ok).toBe(true);
  const messages: string[] = [];
  let delivery = true;
  const tick = (at: string, blocked: Record<string, string> = {}) => observeReviewerZeroResults({
    stateRoot: root, home, now: new Date(at), windowMin: 180, routing: { mix: { 'claude-acp': 1 }, blocked },
    runs: [], workSubjects: new Set([`${entry.pr}@${entry.head}`]), logTail: () => '', post: (_key, message) => { if (!delivery) return false; messages.push(message); return 1; },
  });
  const status = () => JSON.parse(readFileSync(join(home, 'reviewer-zero-results.json'), 'utf8'))['claude-acp']?.status;
  return { root, home, io, entry, messages, tick, status, failDelivery: () => { delivery = false; }, recoverDelivery: () => { delivery = true; } };
}

test('an assigned reviewer alerts once at the deadline and closes on a recorded result', () => {
  const w = world();
  w.tick('2026-12-21T02:59:59Z');
  expect(w.messages).toEqual([]);
  w.tick('2026-12-21T03:00:00Z');
  w.tick('2026-12-21T03:01:00Z');
  expect(w.messages).toEqual(['Reviewer claude-acp: zero recorded review results for 3.0 hours; most frequent reason: no recorded review result']);
  expect(w.status()).toBe('open');
  expect(recordReviewResult(w.io, { ...w.entry, reviewer: 'claude-acp', reviewed: true, verdict: 'PASS' }, new Date('2026-12-21T03:02:00Z')).ok).toBe(true);
  w.tick('2026-12-21T03:03:00Z');
  expect(w.status()).toBe('closed');
  expect(w.messages).toHaveLength(1);
});

test('blocked reviewers are normal stops, and delivery failures retry instead of claiming success', () => {
  const w = world();
  w.tick('2026-12-21T03:00:00Z', { 'claude-acp': '80% cap reached', glm: 'forbidden' });
  expect(w.messages).toEqual([]);
  expect(w.status()).toBe('normal-stop');
  w.failDelivery();
  expect(w.tick('2026-12-21T03:01:00Z').join(' ')).toContain('delivery failed');
  expect(w.status()).toBe('normal-stop');
  w.recoverDelivery();
  w.tick('2026-12-21T03:02:00Z');
  expect(w.status()).toBe('open');
  expect(w.messages).toHaveLength(1);
});

test('a failed review remains a drought and its recorded reason is a single line', () => {
  const w = world();
  expect(recordReviewResult(w.io, { ...w.entry, reviewer: 'claude-acp', reviewed: false, verdict: null, failureReason: 'backend\ntimeout' }, new Date('2026-12-21T00:10:00Z')).ok).toBe(true);
  w.tick('2026-12-21T03:00:00Z');
  expect(w.messages).toEqual(['Reviewer claude-acp: zero recorded review results for 3.0 hours; most frequent reason: backend timeout']);
});

test('an old assignment with no current work does not raise an alert', () => {
  const w = world();
  const facts = observeReviewerZeroResults({ stateRoot: w.root, home: w.home, now: new Date('2026-12-22T00:00:00Z'), windowMin: 180,
    routing: { mix: { 'claude-acp': 1 }, blocked: {} }, runs: [], workSubjects: new Set(), logTail: () => '',
    post: () => { throw new Error('unexpected alert'); } });
  expect(facts).toEqual([]);
});

test('a corrupt incident state or ledger cannot become a zero-results alert', () => {
  const w = world();
  expect(w.tick('2026-12-21T03:00:00Z', { 'claude-acp': 'unknown' }).join(' ')).toContain('unavailable');
  expect(w.messages).toEqual([]);
  w.tick('2026-12-21T00:01:00Z');
  writeFileSync(join(w.home, 'reviewer-zero-results.json'), '{broken');
  expect(w.tick('2026-12-21T03:00:00Z').join(' ')).toContain('unavailable');
  expect(w.messages).toEqual([]);
  writeFileSync(join(w.home, 'reviewer-zero-results.json'), '{}');
  writeFileSync(join(w.root, 'stage-ledger', 'review.jsonl'), '{broken\n');
  expect(w.tick('2026-12-21T03:00:00Z').join(' ')).toContain('unavailable');
  expect(w.messages).toEqual([]);
});

test('an interrupted delivery is retried with the same idempotency key', () => {
  const w = world();
  const delivered = join(w.root, 'delivered');
  const input = {
    stateRoot: w.root, home: w.home, now: new Date('2026-12-21T03:00:00Z'), windowMin: 180,
    routing: { mix: { 'claude-acp': 1 }, blocked: {} }, runs: [], workSubjects: new Set([`${w.entry.pr}@${w.entry.head}`]), logTail: () => '',
  };
  const keys: string[] = [];
  observeReviewerZeroResults({ ...input, post: key => { keys.push(key); writeFileSync(delivered, key); throw new Error('interrupted after delivery'); } });
  expect(existsSync(delivered)).toBe(true);
  observeReviewerZeroResults({ ...input, post: key => { keys.push(key); return null; } });
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBe(keys[1]);
  expect(w.status()).toBe('open');
});

test('two processes observing the same drought record only one alert', async () => {
  const w = world();
  const output = join(w.root, 'posts');
  const modulePath = join(import.meta.dir, 'reviewer-zero-results.ts');
  const script = `import { appendFileSync } from 'node:fs';
    import { observeReviewerZeroResults } from ${JSON.stringify(modulePath)};
    observeReviewerZeroResults({ stateRoot: ${JSON.stringify(w.root)}, home: ${JSON.stringify(w.home)}, now: new Date('2026-12-21T03:00:00Z'), windowMin: 180,
      routing: { mix: { 'claude-acp': 1 }, blocked: {} }, runs: [], workSubjects: new Set([${JSON.stringify(`${w.entry.pr}@${w.entry.head}`)}]), logTail: () => '',
      post: key => { appendFileSync(${JSON.stringify(output)}, key + '\\n'); return 1; } });`;
  const a = Bun.spawn([process.execPath, '-e', script], { stdout: 'pipe', stderr: 'pipe' });
  const b = Bun.spawn([process.execPath, '-e', script], { stdout: 'pipe', stderr: 'pipe' });
  expect(await Promise.all([a.exited, b.exited])).toEqual([0, 0]);
  expect(readFileSync(output, 'utf8').trim().split('\n')).toHaveLength(1);
  expect(w.status()).toBe('open');
});

test('a reviewer with only a start event and no result alerts once at the deadline', () => {
  const root = mkdtempSync(join(tmpdir(), 'review-zero-start-only-')); roots.push(root);
  const home = agentHome(root, 'review-loop');
  const io = liveReviewIo(root)!;
  const t0 = new Date('2026-12-21T00:00:00Z');
  const entry = { pr: 11, head: 'b'.repeat(40), actor: 'REVIEW', via: 'review-loop' as const };
  expect(requestReview(io, entry, t0).ok).toBe(true);
  expect(startReviewRun(io, { ...entry, reviewer: 'claude-acp', slotToken: 'slot-1', pid: 23456 }, t0).ok).toBe(true);
  const messages: string[] = [];
  const tick = (at: string) => observeReviewerZeroResults({
    stateRoot: root, home, now: new Date(at), windowMin: 180, routing: { mix: { 'claude-acp': 1 }, blocked: {} },
    runs: [], workSubjects: new Set([`${entry.pr}@${entry.head}`]), logTail: () => '',
    post: (_key, message) => { messages.push(message); return 1; },
  });
  tick('2026-12-21T02:59:59Z');
  expect(messages).toEqual([]);
  tick('2026-12-21T03:00:00Z');
  tick('2026-12-21T03:01:00Z');
  expect(messages).toEqual(['Reviewer claude-acp: zero recorded review results for 3.0 hours; most frequent reason: no recorded review result']);
  expect(JSON.parse(readFileSync(join(home, 'reviewer-zero-results.json'), 'utf8'))['claude-acp']?.status).toBe('open');
  expect(recordReviewResult(io, { ...entry, reviewer: 'claude-acp', reviewed: true, verdict: 'PASS' }, new Date('2026-12-21T03:02:00Z')).ok).toBe(true);
  tick('2026-12-21T03:03:00Z');
  expect(JSON.parse(readFileSync(join(home, 'reviewer-zero-results.json'), 'utf8'))['claude-acp']?.status).toBe('closed');
  expect(messages).toHaveLength(1);
});
