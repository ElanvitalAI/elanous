import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resourceLedgerPath } from '../../resource-ledger/resource-ledger.js';
import { acceptSpotSignal } from '../../worker/spot-park.js';
import { spotSignalOf } from './gone-host.js';

const roots: string[] = [];
function root() { const r = mkdtempSync(join(tmpdir(), 'gone-host-')); roots.push(r); return r; }
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
function hostRow(r: string, meta: Record<string, unknown>, declaredState = 'live') {
  const path = resourceLedgerPath(r);
  mkdirSync(join(r, 'resource-ledger'), { recursive: true });
  writeFileSync(path, JSON.stringify({ event: 'world-actor', at: new Date().toISOString(), by: 'test', actor: { id: 'host:worker', kind: 'host', host: 'worker', mode: 'owner', registered: true, declaredState, meta } }) + '\n');
}
const signal = (r: string) => spotSignalOf(r, 'worker');

test('a drain signal takes precedence', () => {
  const r = root();
  acceptSpotSignal(r, 'worker', 'rebalance', new Date().toISOString(), Date.now(), () => {}, () => {});
  expect(signal(r)).toBe('rebalance');
});
test('an expired spot lease interrupts', () => {
  const r = root(); hostRow(r, { tags: ['billing:spot'], leaseEndsAt: '2000-01-01T00:00:00Z' });
  expect(signal(r)).toBe('interrupt');
});
test('a live or held spot does not interrupt', () => {
  const r = root(); hostRow(r, { tags: ['billing:spot'], leaseEndsAt: '2100-01-01T00:00:00Z', health: 'reserved' });
  expect(signal(r)).toBeUndefined();
});
test('a closed fixed host does not interrupt', () => {
  const r = root(); hostRow(r, { tags: ['billing:fixed'] }, 'off');
  expect(signal(r)).toBeUndefined();
});
test('closed and removed spot hosts interrupt', () => {
  const closed = root(); hostRow(closed, { tags: ['billing:spot'] }, 'off');
  const removed = root(); hostRow(removed, { tags: ['billing:spot'], registryState: 'removed' });
  expect(signal(closed)).toBe('interrupt');
  expect(signal(removed)).toBe('interrupt');
});
test('slow or retired but not closed spots do not interrupt', () => {
  const r = root(); hostRow(r, { tags: ['billing:spot'], registryState: 'retired', health: 'unhealthy', leaseEndsAt: 'not-a-date' });
  expect(signal(r)).toBeUndefined();
});
test('fixed billing overrides a stale preemptible flag', () => {
  const r = root(); hostRow(r, { tags: ['billing:fixed'], preemptible: true, registryState: 'removed' });
  expect(signal(r)).toBeUndefined();
});
test('an unreadable ledger does not interrupt', () => {
  const r = root(); mkdirSync(resourceLedgerPath(r), { recursive: true });
  expect(signal(r)).toBeUndefined();
});
test('the rows of another server answer nothing, and a new row is seen by the next question', () => {
  const r = root(); hostRow(r, { tags: ['billing:spot'], registryState: 'removed' });
  expect([spotSignalOf(r, 'worker'), spotSignalOf(r, 'other')]).toEqual(['interrupt', undefined]);
  hostRow(r, { tags: ['billing:spot'], registryState: 'active', note: 'back again' });
  expect(spotSignalOf(r, 'worker')).toBeUndefined();
});
