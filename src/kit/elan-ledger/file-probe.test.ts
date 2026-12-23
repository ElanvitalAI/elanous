import { test, expect } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileProbe } from './index.js';

test('file probe reads numeric facts and fails closed for missing, malformed and escaping files', () => {
  const root = mkdtempSync(join(tmpdir(), 'rx-file-'));
  try {
    mkdirSync(join(root, 'data'));
    writeFileSync(join(root, 'data', 'facts.json'), '{"met":{"x":0,"bad":"0"}}');
    symlinkSync(tmpdir(), join(root, 'escape'));
    const read = fileProbe(root);
    const p = (arg: string) => read({kind: 'file', arg});
    expect(p('data/facts.json#met.x==0')).toBe(true);
    expect(p('data/facts.json#met.x>0')).toBe(false);
    expect(p('data/facts.json#met.bad==0')).toBeNull();
    expect(p('data/missing#x==0')).toBeNull();
    expect(p('../outside#x==0')).toBeNull();
    expect(p('escape/outside#x==0')).toBeNull();
    expect(p('data/facts.json#missing==0')).toBeNull();
    expect(read({kind: 'door-ran', arg: 'x'})).toBeNull();
    writeFileSync(join(root, 'data', 'facts.json'), '{broken');
    expect(p('data/facts.json#met.x==0')).toBeNull();
  } finally { rmSync(root, {recursive:true, force:true}); }
});
