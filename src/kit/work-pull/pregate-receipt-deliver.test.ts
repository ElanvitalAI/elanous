// HAND-PREGATE-RECEIPT-HQ-SYNC scene: a «remote hand host» (its own seat-state root) keeps a PASS lane → HQ's PREGATE-GREEN
// gets the same bytes (push and collect) · a forged receipt is refused and never written.
import { afterEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { arrivalRate, collectFromHost, deliverReceipt, diskHostPort, packB64, receiptFact, unpackB64, verifyReceiptPair } from './pregate-receipt-deliver.js';

const HEAD = '0dfc279448843c89f5d75c670254295e9b6f0be0';
const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const scratch = (): string => { const r = mkdtempSync(join(tmpdir(), 'receipt-hq-')); roots.push(r); return r; };

function pair(over: { status?: string; head?: string; pr?: number; host?: string } = {}): { receipt: Buffer; summary: Buffer } {
  const status = over.status ?? 'LIGHT_PASS_NOT_FULL_GATE';
  const receipt = Buffer.from(JSON.stringify({ schema: 1, head: over.head ?? HEAD, pr: over.pr ?? 45038, host: over.host ?? 'hand-host-a', status, steps: [] }));
  const summary = Buffer.from(JSON.stringify({ status, head: over.head ?? HEAD, host: over.host ?? 'hand-host-a', receiptSha256: createHash('sha256').update(receipt).digest('hex') }) + '\n');
  return { receipt, summary };
}

/** A remote hand host's seat-state root holding one kept lane (what pregate.py lane_receipt_path writes there). */
function remoteLane(root: string, p: { receipt: Buffer; summary: Buffer }, lane = `45038-${HEAD.slice(0, 12)}-hand-host-a`): string {
  const dir = join(root, 'seat-state', 'RES', 'evidence', 'PREGATE-GREEN', lane);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'receipt.json'), p.receipt);
  writeFileSync(join(dir, 'SUMMARY.json'), p.summary);
  return join(root, 'seat-state', 'RES', 'evidence', 'PREGATE-GREEN');
}

describe('HAND-PREGATE-RECEIPT-HQ-SYNC', () => {
  test('push: a hand host PASS (gzip·b64 over the forwarded word) lands byte-identical in HQ PREGATE-GREEN · again = already', () => {
    const hq = join(scratch(), 'PREGATE-GREEN');
    const p = pair();
    const r = deliverReceipt(hq, { pr: 45038, head: HEAD, host: 'hand-host-a', receipt: unpackB64(packB64(p.receipt)), summary: unpackB64(packB64(p.summary)) });
    expect(r).toEqual({ state: 'delivered', lane: `45038-${HEAD.slice(0, 12)}-hand-host-a` });
    expect(readFileSync(join(hq, r.lane, 'receipt.json')).equals(p.receipt)).toBe(true);
    expect(readFileSync(join(hq, r.lane, 'SUMMARY.json')).equals(p.summary)).toBe(true);
    expect(deliverReceipt(hq, { pr: 45038, head: HEAD, host: 'hand-host-a', ...p }).state).toBe('already');
  });

  test('forged: changed receipt bytes · swapped head · RED status · other PR are refused and nothing is written', () => {
    const hq = join(scratch(), 'PREGATE-GREEN');
    const p = pair();
    const tampered = Buffer.from(p.receipt.toString().replace('"steps":[]', '"steps":["ok"]'));
    expect(deliverReceipt(hq, { pr: 45038, head: HEAD, host: 'hand-host-a', receipt: tampered, summary: p.summary })).toMatchObject({ state: 'refused', reason: 'receipt-sha-mismatch' });
    const other = 'a'.repeat(40);
    expect(verifyReceiptPair({ pr: 45038, head: other, host: 'hand-host-a', ...p })).toBe('head-mismatch');
    expect(verifyReceiptPair({ pr: 45038, head: HEAD, host: 'hand-host-a', ...pair({ status: 'RED' }) })).toBe('not-pass');
    expect(verifyReceiptPair({ pr: 1, head: HEAD, host: 'hand-host-a', ...p })).toBe('pr-mismatch');
    expect(verifyReceiptPair({ pr: 45038, head: HEAD, host: '../etc', ...p })).toBe('bad-host');
    expect(existsSync(hq)).toBe(false);
  });

  test('collect: HQ pulls the lane a hand host kept (older pregate copy · no push) · KPI arrival 0 → 100% · forged lane refused', () => {
    const hq = join(scratch(), 'hq', 'PREGATE-GREEN');
    const remoteRoot = scratch();
    const good = pair();
    const remoteGreen = remoteLane(remoteRoot, good);
    const forged = pair({ pr: 45039 });
    remoteLane(remoteRoot, { receipt: Buffer.from(forged.receipt.toString().replace('LIGHT_PASS', 'LIGHT_PASS ')), summary: forged.summary }, `45039-${HEAD.slice(0, 12)}-hand-host-a`);
    const port = diskHostPort(remoteGreen);
    const before = arrivalRate(port.lanes(180), (l) => existsSync(join(hq, l, 'SUMMARY.json')));
    expect(before).toEqual({ pass: 2, atHq: 0, rate: 0 });
    const { results } = collectFromHost(hq, port, 180);
    const byLane = Object.fromEntries(results.map((r) => [r.lane, r]));
    expect(byLane[`45038-${HEAD.slice(0, 12)}-hand-host-a`]!.state).toBe('delivered');
    expect(byLane[`45039-${HEAD.slice(0, 12)}-hand-host-a`]).toMatchObject({ state: 'refused', reason: 'receipt-sha-mismatch' });
    expect(existsSync(join(hq, `45039-${HEAD.slice(0, 12)}-hand-host-a`))).toBe(false);
    expect(arrivalRate([`45038-${HEAD.slice(0, 12)}-hand-host-a`], (l) => existsSync(join(hq, l, 'SUMMARY.json'))).rate).toBe(1);
    expect(collectFromHost(hq, port, 180).results.find((r) => r.lane.startsWith('45038'))!.state).toBe('already');
  });

  test('fact rows: delivered / refused / not-delivered carry pr · head12 · host · source', () => {
    expect(receiptFact({ state: 'not-delivered', pr: 7, head: HEAD, host: 'h', lane: 'x', via: 'push', reason: 'ssh' }))
      .toMatchObject({ type: 'green', state: 'receipt-not-delivered', ref: 'pr:7', to: HEAD.slice(0, 12), from: 'h', source: 'pregate-receipt', result: 'ssh' });
    expect(receiptFact({ state: 'delivered', pr: 7, head: HEAD, host: 'h', lane: 'x', via: 'push' }).state).toBe('receipt-delivered');
  });
});
