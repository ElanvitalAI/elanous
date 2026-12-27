import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { managerLedgerTick } from './manager-act.js';

test('expired holds are validated, retried on failure and closed holds are ignored', async () => {
  const root = mkdtempSync(join(tmpdir(), 'manager-holds-'));
  try {
    const dir = join(root, 'land-graph'); mkdirSync(dir);
    writeFileSync(join(dir, 'ledger.jsonl'), '');
    const hold = { at: '2026-12-23T00:00:00Z', event: 'train.parked', pr: 7, head: 'a'.repeat(40), why: 'hold: cheap-check-abc queued', owner: 'GATE-DESK', reasonCode: 'gate-check-queue', until: '2026-12-23T00:01:00Z' };
    const file = join(dir, 'train.jsonl'), rx = join(dir, 'manager-prescriptions.jsonl');
    const rows = (...r: unknown[]) => writeFileSync(file, r.map(x => JSON.stringify(x)).join('\n') + '\n');
    const now = new Date('2026-12-23T00:01:00Z');
    let calls = 0;
    const doors = { execute: async () => { calls++; return calls === 1 ? '' : 'receipt'; }, escalate: () => 'receipt' };
    for (const invalid of [{ ...hold, owner: 'unknown' }, { ...hold, reasonCode: 'unknown' }, { ...hold, until: 'unknown' }, { ...hold, why: 'hold: draft' }]) {
      rows(invalid); await managerLedgerTick(root, now, doors);
    }
    rows(hold, { event: 'train.unpark', pr: 7 }); await managerLedgerTick(root, now, doors);
    expect(calls).toBe(0); expect(existsSync(rx)).toBe(false);
    rows(hold); await managerLedgerTick(root, now, doors);
    expect(JSON.parse(readFileSync(rx, 'utf8').trim()).event).toBe('door-error');
    await managerLedgerTick(root, now, doors); await managerLedgerTick(root, now, doors);
    const written = readFileSync(rx, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(calls).toBe(2);
    expect(written.map(r => r.event)).toEqual(['door-error', 'prescription']);
    expect(written[1]).toMatchObject({ pr: 7, owner: 'GATE-DESK', reason: 'gate-check-queue', expiry: '2026-12-23T00:01:00Z', requestId: 'receipt' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
