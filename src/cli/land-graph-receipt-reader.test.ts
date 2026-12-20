import { createHash } from 'node:crypto';
import { afterEach, describe, expect, test } from 'bun:test';
import { rmSync, cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decide, type PrInfo } from '../land-graph/land-graph.js';
import { readFocused as readFocusedEvidence } from '../land-graph/receipt-evidence.js';
import { createLedgerSshGrep, parseFocused, readFocused, readReceipt, type RemoteGrep } from './land-graph-cli.js';

test('the CLI exposes the dedicated focused-evidence reader', () => {
  expect(readFocused).toBe(readFocusedEvidence);
});

// Fixtures = real RES pregate.py GREEN-lane receipt dirs (home path sanitized to /Users/op, process lists dropped;
// 39636's rawSha256['focused.raw'] re-hashed after the sanitize). Layout: <PR>-<head12>-<host>/{receipt.json,SUMMARY.json[,focused.raw]}.
const FIX = join(import.meta.dir, 'fixtures', 'land-graph-receipts');
// Remote reads persist a swept marker or a verified mirror. Keep both out of the shared fixture.
const caches: string[] = [];
afterEach(() => {
  for (const dir of caches.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function remoteFixture(name: string) {
  const dir = mkdtempSync(join(tmpdir(), 'lg-remote-'));
  caches.push(dir);
  return { ...readReceipt(join(FIX, name))!, dir };
}
const remoteMissing: RemoteGrep = () => ({ ok: false, stdout: 'RAW-MISSING\n', missing: true });
const remoteDown: RemoteGrep = () => ({ ok: false, stdout: '', missing: false });
const remoteNever: RemoteGrep = () => { throw new Error('remote must not be asked when a local raw exists'); };

describe('pregate receipt reader (real light/full receipt layout)', () => {
  test('receipt.json fields: head, ssh host (not actualHost), focused files, rawDir, focused step exit, raw SHA', () => {
    const r = readReceipt(join(FIX, '39636-125b88e8f22c-msb1'))!;
    expect(r.head).toBe('125b88e8f22c97dca0df7d93f5e03afd93ae9046');
    expect(r.host).toBe('msb1');
    expect(r.rawDir).toBe('/var/folders/6w/lwcnwd3146s1sd01fxn67ggr0000gn/T/res-a161-2sfybtkj');
    expect(r.focusedExit).toBe(0);
    expect(r.focusedSha).toMatch(/^[0-9a-f]{64}$/);
    const red = readReceipt(join(FIX, '39192-d707b9f6643c-minim5'))!;
    expect(red.host).toBe('minim5');
    expect(red.focusedExit).toBe(1);
  });

  test('local focused.raw next to the receipt (SHA match) → bun summary 24 pass 0 fail, no ssh', () => {
    expect(readFocused(readReceipt(join(FIX, '39636-125b88e8f22c-msb1'))!, remoteNever)).toEqual({ pass: 24, fail: 0 });
  });

  test('a SHA mismatch remains unreadable even when the remote raw was swept', () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'lg-rcpt-')), '39636-125b88e8f22c-msb1');
    cpSync(join(FIX, '39636-125b88e8f22c-msb1'), dir, { recursive: true });
    writeFileSync(join(dir, 'focused.raw'), ' 99 pass\n 0 fail\n');
    expect(readFocused(readReceipt(dir)!, remoteMissing)).toBe('unreadable');
  });

  test('raws/ subdir mirror is read', () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'lg-rcpt-')), '39636-125b88e8f22c-msb1');
    cpSync(join(FIX, '39636-125b88e8f22c-msb1'), dir, { recursive: true });
    mkdirSync(join(dir, 'raws')); cpSync(join(dir, 'focused.raw'), join(dir, 'raws', 'focused.raw'));
    writeFileSync(join(dir, 'focused.raw'), 'other run\n');
    expect(readFocused(readReceipt(dir)!, remoteNever)).toEqual({ pass: 24, fail: 0 });
  });

  test('host temp rawDir swept: the receipt step exit is what is left (0 → swept pass · 1 → swept fail)', () => {
    expect(readFocused(remoteFixture('40085-e6d2f3e7bf37-minim5'), remoteMissing)).toEqual({ swept: true, exit: 0 });
    expect(readFocused(remoteFixture('39192-d707b9f6643c-minim5'), remoteMissing)).toEqual({ swept: true, exit: 1 });
  });

  test('host unreachable stays unreadable (the raw may still be there)', () => {
    expect(readFocused(remoteFixture('40085-e6d2f3e7bf37-minim5'), remoteDown)).toBe('unreadable');
  });

  test('ssh grep output parses like coach-land.sh', () => {
    const stdout = ' 26 pass\n 0 fail\n';
    const remote: RemoteGrep = () => ({ ok: true, stdout, missing: false });
    const receipt = remoteFixture('40085-e6d2f3e7bf37-minim5');
    const focusedSha = createHash('sha256').update(stdout).digest('hex');
    expect(readFocused({ ...receipt, focusedSha }, remote)).toEqual({ pass: 26, fail: 0 });
    expect(parseFocused('(pass) a > b [1ms]\n\n 3 pass\n 2 fail\n 9 expect() calls\n')).toEqual({ pass: 3, fail: 2 });
    expect(parseFocused('(pass) only names\n')).toBe('unreadable');
  });
});

describe('decide on the read focused result', () => {
  const pr: PrInfo = { number: 40085, head: 'e6d2f3e7bf3707772484e38aac88ed1e3a5eb87c', base: 'main', draft: false, state: 'OPEN', title: 't', author: 'TC', files: ['src/compact/pipeline.ts'] };
  const receipt = readReceipt(join(FIX, '40085-e6d2f3e7bf37-minim5'))!;
  const facts = { pr, receipt, olderReceiptHead: null, hold: null, security: [], landedBefore: false };
  test('readable 0 fail → land', () => {
    expect(decide({ ...facts, focused: { pass: 24, fail: 0 } }).action).toBe('land');
  });
  test('swept exit 0 → land (JUD-RELAX: the receipt step exit is the 0-fail evidence) · swept exit 1 → refuse baseline-failing-focused', () => {
    expect(decide({ ...facts, focused: { swept: true, exit: 0 } })).toMatchObject({ action: 'land' });
    expect(decide({ ...facts, focused: { swept: true, exit: 0 } }).why).toContain('focused step exit 0 (raw swept)');
    expect(decide({ ...facts, focused: { swept: true, exit: 1 } })).toMatchObject({ action: 'refuse', cls: 'baseline-failing-focused', why: 'focused step exit 1 (raw swept)' });
  });
});

describe('ssh raw read remembers a down host (JUDGE-BUTLER-PHANTOM-CAPSULE)', () => {
  test('connect failure (255) asks the host once per process · other hosts still asked · RAW-MISSING (3) does not mark down', () => {
    const asked: string[] = [];
    const grep = createLedgerSshGrep((host) => {
      asked.push(host);
      if (host === 'minim5') return { status: 255, stdout: '' };
      if (host === 'msb1') return { status: 3, stdout: 'RAW-MISSING\n' };
      return { status: 0, stdout: ' 7 pass\n 0 fail\n' };
    }, () => null);
    expect(grep('minim5', '/tmp/a')).toEqual({ ok: false, stdout: '', missing: false });
    expect(grep('minim5', '/tmp/b')).toEqual({ ok: false, stdout: '', missing: false });
    expect(grep('msb1', '/tmp/c')).toEqual({ ok: false, stdout: 'RAW-MISSING\n', missing: true });
    expect(grep('msb1', '/tmp/d')).toEqual({ ok: false, stdout: 'RAW-MISSING\n', missing: true });
    expect(grep('aws2', '/tmp/e')).toEqual({ ok: true, stdout: ' 7 pass\n 0 fail\n', missing: false });
    expect(asked).toEqual(['minim5', 'msb1', 'msb1', 'aws2']);
  });
  test('spawn timeout (status null) also marks the host down', () => {
    let calls = 0;
    const grep = createLedgerSshGrep(() => { calls += 1; return { status: null, stdout: '' }; }, () => null);
    grep('mbp', '/tmp/a'); grep('mbp', '/tmp/b'); grep('mbp', '/tmp/c');
    expect(calls).toBe(1);
  });
});

describe('LAND-RECEIPT-REHOME: a host the guardian ledger rules out is never ssh\'d', () => {
  test('unavailable host → skipped at once with reason host-unavailable · zero ssh · an available host is still asked', () => {
    const asked: string[] = [];
    const grep = createLedgerSshGrep((host) => { asked.push(host); return { status: 0, stdout: ' 3 pass\n 0 fail\n' }; },
      (host) => (host === 'office-a' ? 'host-unavailable office-a (unhealthy)' : null));
    expect(grep('office-a', '/tmp/x')).toEqual({ ok: false, stdout: '', missing: false, skipped: 'host-unavailable office-a (unhealthy)' });
    expect(grep('office-a', '/tmp/y').skipped).toBe('host-unavailable office-a (unhealthy)');
    expect(grep('cloud-b', '/tmp/z')).toEqual({ ok: true, stdout: ' 3 pass\n 0 fail\n', missing: false });
    expect(asked).toEqual(['cloud-b']);
  });
  test('readFocused over a skipped host stays fail-closed unreadable (the step exit is not used while the raw may still exist)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rehome-read-'));
    const grep = createLedgerSshGrep(() => { throw new Error('must not ssh'); }, () => 'host-unavailable office-a (reserved)');
    const r = { dir, host: 'office-a', rawDir: '/tmp/res-a161-x', focusedExit: 0 } as unknown as Parameters<typeof readFocused>[0];
    expect(readFocused(r, grep)).toBe('unreadable');
  });
});
