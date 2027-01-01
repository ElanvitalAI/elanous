import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { signingCache } from './sign-cache.js';
import { createLedgerSshGrep, readFocused, withReceiptRound } from '../../land-graph/receipt-evidence.js';
import type { PrFacts } from '../../judge-butler/done-when.js';

test('slice saves retain unused lists until the final save', () => {
  const root = mkdtempSync(join(tmpdir(), 'judge-lists-'));
  try {
    const file = join(root, 'cache'), dir = `${file}.scenes`;
    const cache = signingCache(root, () => null, () => {}, { file, epoch: () => 'rules', scenes: () => new Map([['scene', 'world']]) });
    cache.beginPass();
    cache.begin(1)({ pr: 1, merged: true, landedHead: 'a'.repeat(40), ledgerHead: 'a'.repeat(40), files: [], securityFindings: [], receipt: null, binding: null } as PrFacts, true);
    cache.flushSlice();
    mkdirSync(dir, { recursive: true });
    const unused = join(dir, `${'f'.repeat(64)}.json`); writeFileSync(unused, '[]');
    cache.begin(2)({ pr: 2, merged: true, landedHead: 'b'.repeat(40), ledgerHead: 'b'.repeat(40), files: [], securityFindings: [], receipt: null, binding: null } as PrFacts, true);
    cache.flushSlice();
    expect(existsSync(unused)).toBe(true);
    expect(existsSync(`${file}.d/2.json`)).toBe(true);
    cache.flush(true);
    expect(existsSync(unused)).toBe(false);
    expect(readdirSync(dir)).toHaveLength(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('unreachable receipt host is not mistaken for a missing raw in a walk', () => {
  let calls = 0;
  const memory = { downUntil: () => null, markDown: () => {} } as never;
  const remote = createLedgerSshGrep(() => { calls++; return { status: 255, stdout: '' }; }, () => null, memory);
  const receipt = { dir: '/nonexistent', head: 'a'.repeat(40), host: 'gone', focused: [], rawDir: '/gone', focusedExit: 0 };
  withReceiptRound(() => {
    for (let i = 0; i < 10; i++) expect(readFocused(receipt, remote)).toBe('unreadable');
  });
  expect(calls).toBe(1);
});

test('failed refresh cannot suppress the next retry', () => {
  const cache = signingCache(tmpdir(), () => 1, () => {}, { inactiveRefreshTicks: 100 });
  const head = 'a'.repeat(40);
  const facts: PrFacts = { pr: 101, merged: true, landedHead: head, ledgerHead: head, files: ['src/a.ts'], receipt: null, securityFindings: [], binding: null };
  const deps = { merged: new Map([[101, head]]), landedHead: () => head, prMeta: () => null, receipt: () => null, security: () => [] };
  cache.begin(101)(facts, true);
  expect(cache.tier(101, deps)).toBe('reuse');
  cache.begin(101)({ ...facts, diffReadFailed: true }, false);
  expect(cache.tier(101, deps)).toBe('active');
  cache.begin(101)(facts, true);
  expect(cache.tier(101, deps)).toBe('reuse');
});
