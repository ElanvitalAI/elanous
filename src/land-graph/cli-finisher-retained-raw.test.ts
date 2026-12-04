import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLedgerSshGrep, finisherDeps, readFocused } from '../cli/land-graph-cli.js';
import { readBook, runFinisher, settle, type FinishBook, type FinishDeps } from './finisher.js';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from './land-graph.js';

test('rejects a remotely supplied focused raw whose digest does not match its receipt', () => {
  const dir = mkdtempSync(join(tmpdir(), 'land-raw-'));
  try {
    const raw = ' 1 pass\n 0 fail\n';
    const focusedSha = createHash('sha256').update(raw).digest('hex');
    expect(readFocused({ dir, head: 'a'.repeat(40), host: 'test', focused: [], rawDir: '/missing', focusedSha },
      () => ({ ok: true, stdout: ' 9 pass\n 0 fail\n', missing: false }))).toBe('unreadable');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an old same-head receipt cannot complete a raw recovery without execution proof', () => {
  const head = 'a'.repeat(40);
  const job = { pr: 27, head, kind: 'pregate' as const, state: 'running' as const, at: '2026-01-01T00:00:00Z', pid: 42, rawMissing: true };
  const book: FinishBook = { jobs: { job } };
  settle(book, { now: () => new Date('2026-01-01T00:01:00Z'), alive: () => false, hasReceipt: () => ({ baseline: true }), headNow: () => head });
  expect(book.jobs.job?.state).not.toBe('pass');
});

test('accepts a remote raw only when its full content matches its receipt', () => {
  const raw = 'test output\n 3 pass\n 0 fail\n';
  const focusedSha = createHash('sha256').update(raw).digest('hex');
  expect(readFocused({ dir: '/missing', head: 'a'.repeat(40), host: 'test', focused: [], rawDir: '/missing', focusedSha },
    () => ({ ok: true, stdout: raw, missing: false }))).toEqual({ pass: 3, fail: 0 });
});

test('remote transport reads the whole raw and quotes receipt paths', () => {
  let command = '';
  const fetch = createLedgerSshGrep((_host, cmd) => { command = cmd; return { status: 0, stdout: 'output\n 3 pass\n 0 fail\n' }; }, () => null);
  expect(fetch('test', "/tmp/it's").ok).toBe(true);
  expect(command).toBe(`f='/tmp/it'\\''s/focused.raw'; [ -f "$f" ] || { echo RAW-MISSING; exit 3; }; cat -- "$f"`);
});

test('a corrupt local raw cannot be treated as a swept raw', () => {
  const dir = mkdtempSync(join(tmpdir(), 'land-corrupt-'));
  try {
    writeFileSync(join(dir, 'focused.raw'), ' 9 pass\n 0 fail\n');
    const focusedSha = createHash('sha256').update(' 3 pass\n 0 fail\n').digest('hex');
    expect(readFocused({ dir, head: 'a'.repeat(40), host: 'test', focused: [], rawDir: '/missing', focusedSha, focusedExit: 0 },
      () => ({ ok: false, stdout: '', missing: true }))).toBe('unreadable');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a remote raw without a receipt digest is not evidence', () => {
  expect(readFocused({ dir: '/missing', head: 'a'.repeat(40), host: 'test', focused: [], rawDir: '/missing' },
    () => ({ ok: true, stdout: ' 3 pass\n 0 fail\n', missing: false }))).toBe('unreadable');
});

test('raw recovery requires matching head and execution-bound proof', () => {
  const head = 'a'.repeat(40);
  const book: FinishBook = { jobs: { job: { pr: 27, head, kind: 'pregate', state: 'running', at: '2026-01-01T00:00:00Z', pid: 42, rawMissing: true } } };
  settle(book, { now: () => new Date('2026-01-01T00:01:00Z'), alive: () => false, hasReceipt: () => null, headNow: () => head,
    executionProof: () => ({ exit: 0, receiptBound: true }) });
  expect(book.jobs.job?.state).toBe('pass');
});

test('a running recovery cannot settle even with proof', () => {
  const head = 'a'.repeat(40);
  const book: FinishBook = { jobs: { job: { pr: 27, head, kind: 'pregate', state: 'running', at: '2026-01-01T00:00:00Z', pid: 42, rawMissing: true } } };
  settle(book, { now: () => new Date('2026-01-01T00:01:00Z'), alive: () => true, hasReceipt: () => ({ baseline: true }), headNow: () => head,
    executionProof: () => ({ exit: 0, receiptBound: true }) });
  expect(book.jobs.job?.state).toBe('running');
});

test('a recovery cannot complete after the head changes', () => {
  const head = 'a'.repeat(40);
  const book: FinishBook = { jobs: { job: { pr: 27, head, kind: 'pregate', state: 'running', at: '2026-01-01T00:00:00Z', pid: 42, rawMissing: true } } };
  settle(book, { now: () => new Date('2026-01-01T00:01:00Z'), alive: () => false, hasReceipt: () => ({ baseline: true }), headNow: () => 'b'.repeat(40),
    executionProof: () => ({ exit: 0, receiptBound: true }) });
  expect(book.jobs.job?.state).toBe('failed');
});

test('a confirmed absent raw preserves the recorded focused exit', () => {
  expect(readFocused({ dir: '/missing', head: 'a'.repeat(40), host: 'test', focused: [], rawDir: '/missing', focusedExit: 0 },
    () => ({ ok: false, stdout: '', missing: true }))).toEqual({ swept: true, exit: 0 });
});

test('a raw recovery gets its own one-time job beside the existing pregate', () => {
  const head = 'a'.repeat(40);
  const pr = { number: 27, head, title: 'test' } as PrInfo;
  const book: FinishBook = { jobs: { [`27@${head}`]: { pr: 27, head, kind: 'pregate', state: 'pass', at: '2026-01-01T00:00:00Z' } } };
  let launches = 0;
  const deps: FinishDeps = { now: () => new Date('2026-01-01T00:01:00Z'), alive: () => false, hasReceipt: () => null,
    launchPregate: () => { launches++; return { ok: true, pid: 42 }; }, refresh: () => ({ result: 'up-to-date' }) };
  const candidate = { pr, kind: 'pregate' as const, rawMissing: true };
  expect(runFinisher(book, [candidate], deps, true)[0]?.state).toBe('queued');
  expect(book.jobs[`27@${head}:raw-recovery`]?.rawMissing).toBe(true);
  expect(runFinisher(book, [candidate], deps, true)[0]?.cached).toBe(true);
  expect(launches).toBe(1);
});

test('execution proof binds the exit, log, receipt and retained raw', () => {
  const root = mkdtempSync(join(tmpdir(), 'land-proof-'));
  const previous = process.env.ELANOUS_SEAT_STATE;
  process.env.ELANOUS_SEAT_STATE = root;
  try {
    const head = 'a'.repeat(40);
    const dir = join(root, 'RES', 'evidence', 'PREGATE-GREEN', '27-aaaaaaaaaaaa-host1');
    mkdirSync(dir, { recursive: true });
    const raw = ' 3 pass\n 0 fail\n';
    const receipt = JSON.stringify({ pr: 27, head, host: 'host1', steps: [{ name: 'focused', exit: 0 }], rawSha256: { 'focused.raw': createHash('sha256').update(raw).digest('hex') } });
    const receiptSha256 = createHash('sha256').update(receipt).digest('hex');
    const status = 'LIGHT_PASS_NOT_FULL_GATE';
    const log = join(root, 'run.log');
    writeFileSync(join(dir, 'receipt.json'), receipt);
    writeFileSync(join(dir, 'SUMMARY.json'), JSON.stringify({ status, receiptSha256 }));
    writeFileSync(join(dir, 'focused.raw'), raw);
    writeFileSync(log, JSON.stringify({ status, head, host: 'host1', receiptSha256 }));
    writeFileSync(`${log}.exit`, '0\n');
    const job = { pr: 27, head, kind: 'pregate' as const, state: 'running' as const, at: '2026-01-01T00:00:00Z', rawMissing: true, log };
    const verify = finisherDeps({ root: null, slug: null }, root, []).executionProof!;
    expect(verify(job)).toEqual({ exit: 0, receiptBound: true, baseline: false, tscTimeout: false });
    const retry = { ...job, kind: 'pregate-retry' as const };
    const okBook: FinishBook = { jobs: { retry: { ...retry } } };
    settle(okBook, { now: () => new Date('2026-01-01T00:01:00Z'), alive: () => false, hasReceipt: () => null, headNow: () => head, executionProof: verify });
    expect(okBook.jobs.retry?.state).toBe('pass');
    const timedOutReceipt = JSON.stringify({ pr: 27, head, host: 'host1', steps: [{ name: 'focused', exit: 0 }, { name: 'changed-tsc', exit: 124 }], rawSha256: { 'focused.raw': createHash('sha256').update(raw).digest('hex') } });
    const timedOutSha = createHash('sha256').update(timedOutReceipt).digest('hex');
    writeFileSync(join(dir, 'receipt.json'), timedOutReceipt);
    writeFileSync(join(dir, 'SUMMARY.json'), JSON.stringify({ status, receiptSha256: timedOutSha }));
    writeFileSync(log, JSON.stringify({ status, head, host: 'host1', receiptSha256: timedOutSha }));
    expect(verify(retry)).toEqual({ exit: 0, receiptBound: true, baseline: false, tscTimeout: true });
    const timeoutBook: FinishBook = { jobs: { retry: { ...retry } } };
    settle(timeoutBook, { now: () => new Date('2026-01-01T00:01:00Z'), alive: () => false, hasReceipt: () => null, headNow: () => head, executionProof: verify });
    expect(timeoutBook.jobs.retry?.state).toBe('failed');
    writeFileSync(join(dir, 'focused.raw'), ' 9 pass\n 0 fail\n');
    expect(verify(job)).toBeNull();
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_SEAT_STATE; else process.env.ELANOUS_SEAT_STATE = previous;
    rmSync(root, { recursive: true, force: true });
  }
});

test('tick detects unreadable raw, launches recovery and settles only with execution proof', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-raw-tick-'));
  try {
    const head = 'a'.repeat(40);
    const pr: PrInfo = { number: 27, head, title: 'test', base: 'main', draft: false, state: 'OPEN', author: 'TC', files: ['src/a.ts'], headRef: 'branch' };
    const receipt: Receipt = { dir: '/missing', head, host: 'host1', focused: ['src/a.test.ts'], rawDir: '/missing', focusedExit: 0 };
    let launches = 0;
    let proofs = 0;
    const deps: LandDeps = {
      now: () => new Date(), stateRoot: root, mode: 'live', slots: 0,
      listPrs: async () => [pr], prNow: async () => pr, receipt: () => receipt,
      olderReceiptHead: () => null, focused: () => 'unreadable', security: () => [],
      land: async () => ({ rc: 1, text: '' }), post: () => {}, record: () => {},
      finisher: { launchPregate: () => { launches++; return { ok: true, pid: 42 }; }, alive: () => false,
        executionProof: () => { proofs++; return { exit: 0, receiptBound: true }; }, refresh: () => ({ result: 'error' }) },
    };
    await tickLand(deps);
    expect(launches).toBe(1);
    expect(readBook(root).jobs[`27@${head}:raw-recovery`]?.rawMissing).toBe(true);
    await tickLand(deps);
    expect(proofs).toBe(1);
    expect(readBook(root).jobs[`27@${head}:raw-recovery`]?.state).toBe('pass');
    expect(launches).toBe(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('tick carries swept raw into the timeout retry and rejects renewed timeout proof', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-retry-tick-'));
  const previous = process.env.ELANOUS_SEAT_STATE;
  process.env.ELANOUS_SEAT_STATE = root;
  try {
    const head = 'b'.repeat(40);
    const pr: PrInfo = { number: 28, head, title: 'test', base: 'main', draft: false, state: 'OPEN', author: 'TC', files: ['src/b.ts'], headRef: 'branch' };
    const receipt: Receipt = { dir: '/missing', head, host: 'host1', focused: ['src/b.test.ts'], rawDir: '/missing', focusedExit: 0, red: { failed: [{ name: 'changed-tsc', exit: 124 }] } };
    const dir = join(root, 'RES', 'evidence', 'PREGATE-GREEN', '28-bbbbbbbbbbbb-host2');
    mkdirSync(dir, { recursive: true });
    const raw = ' 3 pass\n 0 fail\n';
    const receiptText = JSON.stringify({ pr: 28, head, host: 'host2', steps: [{ name: 'focused', exit: 0 }, { name: 'changed-tsc', exit: 124 }], rawSha256: { 'focused.raw': createHash('sha256').update(raw).digest('hex') } });
    const receiptSha256 = createHash('sha256').update(receiptText).digest('hex');
    const status = 'LIGHT_PASS_NOT_FULL_GATE';
    const log = join(root, 'retry.log');
    writeFileSync(join(dir, 'receipt.json'), receiptText);
    writeFileSync(join(dir, 'SUMMARY.json'), JSON.stringify({ status, receiptSha256 }));
    writeFileSync(join(dir, 'focused.raw'), raw);
    writeFileSync(log, JSON.stringify({ status, head, host: 'host2', receiptSha256 }));
    writeFileSync(`${log}.exit`, '0\n');
    const executionProof = finisherDeps({ root: null, slug: null }, root, []).executionProof!;
    let proofs = 0;
    const deps: LandDeps = {
      now: () => new Date(), stateRoot: root, mode: 'live', slots: 0,
      listPrs: async () => [pr], prNow: async () => pr, receipt: () => receipt,
      olderReceiptHead: () => null, focused: () => ({ swept: true, exit: 0 }), security: () => [],
      land: async () => ({ rc: 1, text: '' }), post: () => {}, record: () => {},
      finisher: { launchPregate: () => ({ ok: true, pid: 42, log }), alive: () => false,
        executionProof: job => { proofs++; return executionProof(job); }, refresh: () => ({ result: 'error' }) },
    };
    await tickLand(deps);
    expect(readBook(root).jobs[`28@${head}#retry`]?.rawMissing).toBe(true);
    await tickLand(deps);
    expect(proofs).toBe(1);
    expect(readBook(root).jobs[`28@${head}#retry`]?.state).toBe('failed');
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_SEAT_STATE; else process.env.ELANOUS_SEAT_STATE = previous;
    rmSync(root, { recursive: true, force: true });
  }
});

test('ordinary pregate jobs still settle from a same-head receipt', () => {
  const head = 'a'.repeat(40);
  const book: FinishBook = { jobs: { job: { pr: 27, head, kind: 'pregate', state: 'running', at: '2026-01-01T00:00:00Z', pid: 42 } } };
  settle(book, { now: () => new Date('2026-01-01T00:01:00Z'), alive: () => false, hasReceipt: () => ({ baseline: true }) });
  expect(book.jobs.job?.state).toBe('pass');
});
