import { expect, test } from 'bun:test';
import type { TestMachine } from './index.js';
import { lookAtTestMachines } from './probe.js';
import { openTestMachines } from './index.js';
import { lastRoomViewRead } from '../../resource-ledger/room-view.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const row = (over: Partial<TestMachine>): TestMachine => ({ id: 'a', kind: 'windows', processor: 'arm64', entry: { ssh: 'laptop' }, purposes: ['live'], snapshot: 'clean', owner: 'GUARDIAN', ...over });

test('a Mac is asked once for its PCs, names with spaces stay whole, and a personal or cloud machine is never touched', () => {
  const asked: string[] = [];
  const seen = lookAtTestMachines([row({ id: 'laptop' }), row({ id: 'one', carrier: 'laptop', entry: { prlctl: 'Windows 11' } }), row({ id: 'two', carrier: 'here', entry: { prlctl: 'clean' } }),
    row({ id: 'three', carrier: 'here', entry: { prlctl: 'other' } }), row({ id: 'asleep', entry: { ssh: 'asleep' } }), row({ id: 'mine', carrier: 'private', entry: { prlctl: 'Mine' }, personal: true }), row({ id: 'cloud', entry: { ssh: 'cloud' }, cloud: true })],
  (at, command) => { asked.push(`${at}:${command.includes('prlctl')}`); return { ok: at !== 'asleep', out: 'NAME\nWindows 11\nclean\n' }; });
  expect(asked).toEqual(['laptop:true', 'null:true', 'asleep:false']);
  expect(seen.laptop!.vms).toContain('Windows 11');
  expect(seen.here).toEqual({ reachable: true, vms: ['Windows 11', 'clean'] });
  expect(seen.asleep).toEqual({ reachable: false });
});

test('listing test machines reuses the incremental world view after an append', () => {
  const root = mkdtempSync(join(tmpdir(), 'test-machine-view-'));
  try {
    const file = join(root, 'machines.json');
    const registry = openTestMachines({ root, now: new Date('2026-12-27T00:00:00Z') });
    writeFileSync(file, JSON.stringify([row({ id: 'one' })]));
    registry.importFile(file);
    expect(registry.list().map(r => r.id)).toEqual(['one']);
    writeFileSync(file, JSON.stringify([row({ id: 'two' })]));
    registry.importFile(file);
    expect(registry.list().map(r => r.id).sort()).toEqual(['one', 'two']);
    expect(lastRoomViewRead()?.source).toBe('memory');
    expect(lastRoomViewRead()?.fromBytes).toBeGreaterThan(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
