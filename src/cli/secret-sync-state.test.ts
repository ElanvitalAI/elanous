import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EMPTY, openName, readState, sealName, valueMark, writeState } from './secret-sync-state.js';

const secret = new Uint8Array(32).fill(9);

test('what this computer remembers names no key and no value, and comes back as it was', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sync-state-')), path = join(dir, 'state');
  try {
    expect(readState(path)).toEqual(EMPTY);
    const state = { version: 1 as const, round: 'round-1', cursor: 3, pending: false, fullAt: '2026-12-28T00:00:00.000Z',
      items: { ['a'.repeat(64)]: { number: 3, round: 'round-1', value: valueMark(secret, 'demo-value'), name: sealName(secret, 'DEMO_KEY_A') } } };
    writeState(path, state);
    const text = readFileSync(path, 'utf8');
    expect(text).not.toContain('DEMO_KEY_A'); expect(text).not.toContain('demo-value');
    expect(readState(path)).toEqual(state);
    expect(openName(secret, readState(path).items['a'.repeat(64)]!.name)).toBe('DEMO_KEY_A');
    expect(() => openName(new Uint8Array(32).fill(8), state.items['a'.repeat(64)]!.name)).toThrow();
    writeFileSync(path, JSON.stringify({ ...state, cursor: -1 }));
    expect(() => readState(path)).toThrow('VAULT_SYNC_STATE_INVALID');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a deletion and a value that says so are not the same', () => {
  expect(valueMark(secret, undefined)).not.toBe(valueMark(secret, ''));
  expect(valueMark(secret, 'demo')).not.toBe(valueMark(new Uint8Array(32).fill(8), 'demo'));
});
