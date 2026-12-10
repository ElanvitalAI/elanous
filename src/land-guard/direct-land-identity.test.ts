// DIRECT-LAND-IDENTITY: direct land's batch receipt and JUD HOLD lookups ask the shared identity door (a main merge keeps a receipt and a
// HOLD · an own-diff change drops the receipt · an unreadable older HOLD stops — fail closed).
import { describe, expect, test } from 'bun:test';
import type { IdentityMatch } from '../kit/receipt-identity/index.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { batchReceiptCarries, holdStops, runCli, type IdentityDeps } from './direct-land-identity.js';

const h = (c: string) => c.repeat(40);
const OLD = h('a'); const MERGED = h('b'); const CHANGED = h('c'); const GONE = h('d'); const MAIN = h('e');
/** OLD and MERGED share the PR-own change (a main merge) · CHANGED is a different change · GONE cannot be read. */
const deps = (seen: string[] = []): IdentityDeps => ({
  carries(kind, old, head, recorded): IdentityMatch {
    seen.push(`${kind}:${old.slice(0, 1)}→${head.slice(0, 1)}${recorded ? `:${recorded.patchId}` : ''}`);
    if (old === GONE || head === GONE) return { same: false, unmeasured: true, reason: 'old: unreadable' };
    if (old === head) return { same: true, via: 'same-head', patchId: 'p1' };
    if ([old, head].every(x => x === OLD || x === MERGED)) return { same: true, via: 'patch-id', patchId: 'p1' };
    return { same: false, unmeasured: false, reason: 'PR-own diff changed' };
  },
  isAncestor: (a, b) => a === MAIN && b === MAIN,
  nowSec: () => 10_000,
});
const receipt = (prs: Record<string, string>, extra: Record<string, unknown> = {}) => ({ status: 'passed', epoch: 9_000, main: MAIN, prs, ...extra });

describe('batch receipt via the identity door', () => {
  test('same head · main-merge head (patch-id) carry · own-diff change and stale / foreign main do not', () => {
    expect(batchReceiptCarries(receipt({ 7: OLD }), '7', OLD, MAIN, 5400, deps())).toEqual({ ok: true, via: 'same-head' });
    expect(batchReceiptCarries(receipt({ 7: OLD }), '7', MERGED, MAIN, 5400, deps())).toEqual({ ok: true, via: 'patch-id' });
    expect(batchReceiptCarries(receipt({ 7: OLD }), '7', CHANGED, MAIN, 5400, deps())).toEqual({ ok: false, why: 'PR-own diff changed' });
    expect(batchReceiptCarries(receipt({ 7: OLD }, { epoch: 1 }), '7', OLD, MAIN, 5400, deps())).toEqual({ ok: false, why: 'expired' });
    expect(batchReceiptCarries(receipt({ 7: OLD }, { epoch: 20_000 }), '7', OLD, MAIN, 5400, deps())).toEqual({ ok: false, why: 'epoch in the future' });
    expect(batchReceiptCarries(receipt({ 7: OLD }, { epoch: undefined }), '7', OLD, MAIN, 5400, deps()).ok).toBe(false);
    for (const bad of [null, [], 3, 'passed']) expect(batchReceiptCarries(bad, '7', OLD, MAIN, 5400, deps())).toEqual({ ok: false, why: 'receipt is not an object' });
    expect(batchReceiptCarries(receipt({ 7: OLD }, { main: h('f') }), '7', OLD, MAIN, 5400, deps()).ok).toBe(false);
    expect(batchReceiptCarries(receipt({ 8: OLD }), '7', OLD, MAIN, 5400, deps()).ok).toBe(false);
    expect(batchReceiptCarries(receipt({ 7: GONE }), '7', MERGED, MAIN, 5400, deps()).ok).toBe(false); // unmeasured → preflights
  });
  test('a recorded identities[pr].patchIdVerbatim is handed to the door (RECEIPT-WRITE-IDENTITY field names)', () => {
    const seen: string[] = [];
    batchReceiptCarries(receipt({ 7: OLD }, { identities: { 7: { ownDiffId: 'x', patchIdVerbatim: 'pv1', base: MAIN } } }), '7', MERGED, MAIN, 5400, deps(seen));
    expect(seen).toEqual(['pregate-green:a→b:pv1']);
  });
});

describe('JUD HOLD via the identity door', () => {
  const f = (name: string, doc: Record<string, unknown> | null) => ({ name, read: () => doc });
  test('this head · an older head of the same change · an unreadable older head stop · a changed head and non-HOLD verdicts do not', () => {
    expect(holdStops([f(`jud-7-${OLD.slice(0, 12)}.json`, { verdict: 'HOLD' })], '7', OLD, deps())).toEqual({ stop: true, file: `jud-7-${OLD.slice(0, 12)}.json`, via: 'same-head' });
    expect(holdStops([f(`judb-security-7-${OLD.slice(0, 12)}.json`, { verdict: 'hold', headCommit: OLD })], '7', MERGED, deps())).toMatchObject({ stop: true, via: 'patch-id' });
    expect(holdStops([f(`hold-7-${OLD.slice(0, 12)}.json`, { verdict: 'hold', headCommit: OLD })], '7', CHANGED, deps())).toEqual({ stop: false });
    expect(holdStops([f(`hold-7-${GONE.slice(0, 12)}.json`, { verdict: 'hold', headCommit: GONE })], '7', MERGED, deps())).toMatchObject({ stop: true, via: 'identity-unmeasured' });
    expect(holdStops([f(`hold-7-${OLD.slice(0, 12)}.json`, { verdict: 'hold' })], '7', MERGED, deps())).toMatchObject({ stop: true, via: 'older-head-unreadable' });
    expect(holdStops([f(`jud-7-${OLD.slice(0, 12)}.json`, { verdict: 'pass', headCommit: OLD }), f(`jud-77-${MERGED.slice(0, 12)}.json`, { verdict: 'hold' }), f('review-7-x.json', { verdict: 'hold' })], '7', MERGED, deps())).toEqual({ stop: false });
  });
});

test('the CLI: a valid JSON receipt that is not an object (null) → rc 3 (the preflights run), never a crash', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dl-identity-cli-'));
  try {
    const f = join(dir, 'receipt.json'); writeFileSync(f, 'null');
    expect(runCli(['receipt', f, '7', OLD, MAIN], deps())).toBe(3);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
