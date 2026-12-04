import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withTscSlot } from './live.js';

const dir = mkdtempSync(join(tmpdir(), 'tsc-slot-live-'));
const old = { ...process.env };

test('unreadable policy and malformed ledger refuse rather than launch', () => {
  try {
    process.env.ELANOUS_TSC_SLOTS = '1';
    process.env.ELANOUS_TSC_SLOT_DIR = dir;
    process.env.ELANOUS_TSC_RADIUS_POLICY = join(dir, 'missing-policy');
    let ran = false;
    const body = () => { ran = true; return 0; };
    expect(withTscSlot('land-full', 'test', body, () => {})).toHaveProperty('refused');
    delete process.env.ELANOUS_TSC_RADIUS_POLICY;
    for (const content of ['{', '{}', '[{"pid":1}]', '[{"id":"x","pid":1,"owner":"x","kind":"land-full","gb":-1,"startedAt":1}]']) {
      writeFileSync(join(dir, 'ledger.json'), content);
      expect(withTscSlot('land-full', 'test', body, () => {})).toHaveProperty('refused');
      expect(readFileSync(join(dir, 'ledger.json'), 'utf8')).toBe(content);
    }
    expect(ran).toBe(false);
  } finally {
    process.env = old;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ledger path errors do not enter body', () => {
  const path = join(tmpdir(), `tsc-slot-file-${process.pid}`);
  writeFileSync(path, 'not a directory');
  try {
    process.env.ELANOUS_TSC_SLOTS = '1';
    process.env.ELANOUS_TSC_SLOT_DIR = path;
    let ran = false;
    expect(withTscSlot('land-full', 'test', () => { ran = true; }, () => {})).toHaveProperty('refused');
    expect(ran).toBe(false);
  } finally { process.env = old; rmSync(path, { force: true }); }
});
