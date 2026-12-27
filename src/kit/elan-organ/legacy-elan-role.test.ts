import { afterEach, expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ElanRow } from '../../loop-agent/v5/elan-ledger.js';
import { elanEvents } from './events.js';
import { appendOrganEvent, legacyElanRole, organEventsPath } from './store.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const row = { id: 'elan-test-1', owner: 'organ:studio', parent: 'organ:studio:slot-1', claimedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:10:00.000Z' } as ElanRow;
function fixture() { const root = mkdtempSync(join(tmpdir(), 'legacy-elan-role-')); roots.push(root); return root; }
function record(root: string, role: string, opts: { slot?: string; elan?: string; at?: string; gen?: number } = {}) {
  for (const line of elanEvents([{ kind: 'started', slot: opts.slot ?? 'slot-1', elan: opts.elan ?? 'elan-test-1', role, units: ['u'], brain: null }],
    { spec: { id: 'studio' } as never, gen: opts.gen ?? 1, at: opts.at ?? '2026-01-01T00:05:00.000Z', seq0: 0 })) appendOrganEvent(root, line);
}

test('recovers only the exact Elan and slot during its recorded lifetime', () => {
  const root = fixture();
  record(root, 'wrong-slot', { slot: 'slot-2' });
  record(root, 'wrong-elan', { elan: 'elan-test-2' });
  record(root, 'earlier', { at: '2025-12-31T23:59:59.999Z' });
  record(root, 'later', { at: '2026-01-01T00:10:00.001Z' });
  expect(legacyElanRole(root, row)).toBeNull();
  record(root, 'probe');
  record(root, 'probe', { gen: 2 });
  expect(legacyElanRole(root, row)).toBe('probe');
  expect(legacyElanRole(root, { ...row, parent: 'organ:other:slot-1' })).toBeNull();
  expect(legacyElanRole(root, { ...row, owner: 'organ:../other' })).toBeNull();
});

test('a missing or empty state root leaves the legacy role unknown', () => {
  expect(legacyElanRole(undefined, row)).toBeNull();
  expect(legacyElanRole('', row)).toBeNull();
});

test('conflicting roles are unknown and malformed records fail closed', () => {
  const root = fixture();
  record(root, 'probe');
  record(root, 'repro', { gen: 2 });
  expect(legacyElanRole(root, row)).toBeNull();
  appendFileSync(organEventsPath(root, 'studio', 2), '{broken\n');
  expect(() => legacyElanRole(root, row)).toThrow();
});
