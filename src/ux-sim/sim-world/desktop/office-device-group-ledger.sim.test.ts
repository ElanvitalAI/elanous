import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { simWorldScenarios } from './GOAL-OFFICE-DEVICE-GROUP-LEDGER-PROOF.js';
import { applyOffice, listOffice } from '../../../resource-ledger/office-roster.js';
import { readResourceLedger, recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';

test.each([...simWorldScenarios])('$id', async scene => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'office-scene-'));
  try {
    expect(await scene.run({ universeRoot, seed: 1, engine: 'graph', recorder: { event() {} } } as never)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('owner checks and group removal are atomic; invalid enrolment leaves no row', () => {
  const root = mkdtempSync(join(tmpdir(), 'office-write-'));
  const path = join(root, 'events.jsonl');
  const write = (c: Parameters<typeof applyOffice>[0], by = 'fixture-owner') => applyOffice(c, by, path);
  try {
    write({ op: 'add-group', id: 'fixture-group' });
    expect(() => write({ op: 'add-device', id: 'fixture-device', group: 'missing', role: 'member' })).toThrow('Active office group required');
    expect(() => write({ op: 'add-device', id: 'fixture-device', group: 'fixture-group', role: 'invalid' as never })).toThrow('Invalid office role');
    write({ op: 'add-device', id: 'fixture-device', group: 'fixture-group', role: 'sub-captain' });
    const before = readResourceLedger(path).length;
    expect(() => write({ op: 'tag', id: 'fixture-device', tags: ['fixture-zone'] }, 'fixture-other')).toThrow('owner mismatch');
    expect(() => write({ op: 'tag', id: 'fixture-device', tags: [''] })).toThrow('Invalid office identity');
    expect(readResourceLedger(path).length).toBe(before);
    recordWorldEvents([{ event: 'world-actor', at: new Date().toISOString(), by: 'fixture-owner',
      actor: { id: 'fixture-device', kind: 'office-device', mode: 'owner', owner: 'fixture-other' } }], path);
    expect(() => write({ op: 'remove-group', id: 'fixture-group' })).toThrow('owner mismatch');
    expect(listOffice(path).find(a => a.id === 'fixture-group')?.declaredState).toBe('live');
    const rows = write({ op: 'remove-group', id: 'fixture-group' }, 'OP');
    expect(rows.length).toBe(2);
    expect(listOffice(path).find(a => a.id === 'fixture-device')?.meta).toMatchObject({ groupId: null, repair: 'needs-group' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('unrelated foreign orphans do not block owner removal or repair', () => {
  const root = mkdtempSync(join(tmpdir(), 'office-orphans-'));
  const path = join(root, 'events.jsonl');
  const write = (c: Parameters<typeof applyOffice>[0], by: string) => applyOffice(c, by, path);
  try {
    write({ op: 'add-group', id: 'mine' }, 'alice');
    write({ op: 'add-device', id: 'mine-device', group: 'mine', role: 'member' }, 'alice');
    recordWorldEvents([
      { event: 'world-actor', at: new Date().toISOString(), by: 'bob', actor: { id: 'foreign', kind: 'office-device', mode: 'owner', owner: 'bob', registered: true, meta: { groupId: 'missing' } } },
      { event: 'world-actor', at: new Date().toISOString(), by: 'alice', actor: { id: 'orphan', kind: 'office-device', mode: 'owner', owner: 'alice', registered: true, meta: { groupId: 'missing' } } },
    ], path);
    write({ op: 'remove-group', id: 'mine' }, 'alice');
    expect(listOffice(path).find(a => a.id === 'mine-device')?.meta.groupId).toBeNull();
    write({ op: 'repair' }, 'alice');
    expect(listOffice(path).find(a => a.id === 'orphan')?.meta.groupId).toBeNull();
    expect(listOffice(path).find(a => a.id === 'foreign')?.meta.groupId).toBe('missing');
    expect(() => write({ op: 'tag', id: 'foreign', tags: ['x'] }, 'alice')).toThrow('owner mismatch');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
