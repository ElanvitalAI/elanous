import { afterEach, expect, test } from 'bun:test';
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { executeHeadMove, skipHeadMove } from '../smart-merge/head-move.js';
import { askHandBack } from './hand-back.js';
import { tellSystemJobZeroSuccess } from './system-job-zero-success.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const HOUR = 3_600_000;
const H = (c: string) => c.repeat(40);
const prInfo = (number: number, head: string) => ({
  number, head, headRef: `feat/${number}`, base: 'main', state: 'OPEN', draft: false, title: `PR ${number}`,
  author: 'OP', labels: [], files: ['src/a.ts'], mergeable: 'CONFLICTING', headMove: 'CONFLICTING',
} as never);

function mkRoot() {
  const root = mkdtempSync(join(tmpdir(), 'sysjob-zero-'));
  dirs.push(root);
  return root;
}

test('E1 + C1 + U1: empty hour is silent; 4 clash repairs with module not found tell owner once with top reason and count', async () => {
  const root = mkRoot();
  const t0 = Date.UTC(2026, 11, 25, 10, 0, 0);
  const sent: { key: string; to: string; body: string }[] = [];
  const mail = (key: string, to: string, body: string) => { sent.push({ key, to, body }); return sent.length; };

  expect(tellSystemJobZeroSuccess(root, t0, { mail })).toEqual([]);

  for (let i = 1; i <= 4; i++) {
    const at = t0 + i * 60_000;
    await executeHeadMove(root, prInfo(i, H(String(i))), at, () => at,
      async () => ({ outcome: 'card', cls: 'ERR_MODULE_NOT_FOUND: missing src/foo.ts', headBefore: H(String(i)) } as never),
      () => false);
  }
  const first = tellSystemJobZeroSuccess(root, t0 + 10 * 60_000, { mail });
  expect(first).toHaveLength(1);
  expect(first[0]).toMatchObject({ job: 'clash-repairs', owner: 'TRAIN-MANAGER', attempts: 4, topCount: 4 });
  expect(first[0]!.body).toContain('4 tries');
  expect(first[0]!.body).toContain('ERR_MODULE_NOT_FOUND');

  // Repeated call in same state sends nothing
  expect(tellSystemJobZeroSuccess(root, t0 + 15 * 60_000, { mail })).toEqual([]);
  expect(sent).toHaveLength(1);
});

test('E2: same reason is told once a day; new reason is told at once; failed mail retries next tick', () => {
  const root = mkRoot();
  const t0 = Date.UTC(2026, 11, 25, 10, 0, 0);
  const ledgerFile = join(root, 'land-graph', 'train.jsonl');
  const sent: string[] = [];
  let failMail = true;
  const mail = (_k: string, _to: string, body: string) => { if (failMail) throw Error('db locked'); sent.push(body); return sent.length; };

  askHandBack(root, ledgerFile, 11, H('a'), 20, t0 + 1000, 'worker stalled');
  expect(tellSystemJobZeroSuccess(root, t0 + 2000, { ledgerFile, mail })).toEqual([]);
  expect(sent).toHaveLength(0);

  failMail = false;
  expect(tellSystemJobZeroSuccess(root, t0 + 62_000, { ledgerFile, mail })).toHaveLength(1);

  // Same reason 3 hours later -> silent
  askHandBack(root, ledgerFile, 12, H('b'), 20, t0 + 3 * HOUR, 'worker stalled');
  expect(tellSystemJobZeroSuccess(root, t0 + 3 * HOUR + 1000, { ledgerFile, mail })).toEqual([]);

  // New reason -> told at once
  askHandBack(root, ledgerFile, 13, H('c'), 20, t0 + 4 * HOUR, 'queue unreadable');
  const res = tellSystemJobZeroSuccess(root, t0 + 4 * HOUR + 1000, { ledgerFile, mail });
  expect(res).toHaveLength(1);
  expect(res[0]!.topReason).toBe('queue unreadable');
});

test('success in the hour suppresses notice and clears prior state', async () => {
  const root = mkRoot();
  const t0 = Date.UTC(2026, 11, 25, 10, 0, 0);
  const sent: string[] = [];
  const mail = (_k: string, _to: string, body: string) => { sent.push(body); return sent.length; };

  skipHeadMove(root, prInfo(1, H('1')), t0 + 1000, t0 + 1000, 'boom');
  await executeHeadMove(root, prInfo(2, H('2')), t0 + 2000, () => t0 + 2000,
    async () => ({ outcome: 'merged', headBefore: H('2'), headAfter: H('9') } as never),
    () => true);
  expect(tellSystemJobZeroSuccess(root, t0 + 5000, { mail })).toEqual([]);
  expect(sent).toHaveLength(0);
});

test('E3: unreadable or corrupt ledger is told as unread, not as success', () => {
  const root = mkRoot();
  const t0 = Date.UTC(2026, 11, 25, 10, 0, 0);
  const sent: string[] = [];
  const mail = (_k: string, _to: string, body: string) => { sent.push(body); return sent.length; };
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  const hm = join(root, 'land-graph', 'head-moves.jsonl');
  writeFileSync(hm, 'not-json\n');

  const res = tellSystemJobZeroSuccess(root, t0, { mail });
  expect(res).toHaveLength(1);
  expect(res[0]!.unread).toBe(true);
  expect(res[0]!.body).toContain('unread');

  // Permission error on another ledger
  const gt = join(root, 'land-graph', 'goal-to-main.jsonl');
  writeFileSync(gt, '');
  chmodSync(gt, 0o000);
  try {
    const res2 = tellSystemJobZeroSuccess(root, t0 + 1000, { mail });
    // Note: root user in some containers ignores chmod 000, so only assert if unreadable
    if (res2.length > 0) expect(res2[0]!.unread).toBe(true);
  } finally {
    chmodSync(gt, 0o644);
  }
});
