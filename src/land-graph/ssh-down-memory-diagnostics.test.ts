import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileSshDownMemory, sshDownPath } from './ssh-down-memory';

const roots: string[] = [];
const root = () => { const p = mkdtempSync(join(tmpdir(), 'ssh-down-diagnostic-')); roots.push(p); return p; };
afterEach(() => { for (const p of roots.splice(0)) rmSync(p, { recursive: true, force: true }); });

describe('ssh down persistent memory diagnostics', () => {
  for (const stage of ['lock', 'write', 'rename'] as const) {
    test(`${stage} failure warns and preserves prior on-disk memory across restart`, () => {
      const r = root(); const logs: string[] = []; const now = () => 1_700_000_000_000;
      fileSshDownMemory(r, 60_000, now).markDown('prior');
      const before = readFileSync(sshDownPath(r), 'utf8');
      const failed = fileSshDownMemory(r, 60_000, now, {
        [stage]: () => { throw new Error(`injected ${stage}`); },
        warn: (message) => logs.push(message),
      });
      expect(() => failed.markDown('new')).not.toThrow();
      expect(logs.join('\n')).toContain(`${stage} failed`);
      expect(logs.join('\n')).toContain(`injected ${stage}`);
      expect(readFileSync(sshDownPath(r), 'utf8')).toBe(before);
      const restarted = fileSshDownMemory(r, 60_000, now);
      expect(restarted.downUntil('prior')).not.toBeNull();
      expect(restarted.downUntil('new')).toBeNull();
    });
  }
  test('invalid existing memory warns on read and is not overwritten', () => {
    const r = root(); const file = sshDownPath(r); const logs: string[] = [];
    mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, '{broken');
    const memory = fileSshDownMemory(r, 60_000, Date.now, { warn: (message) => logs.push(message) });
    expect(memory.downUntil('host')).toBeNull();
    expect(() => memory.markDown('host')).not.toThrow();
    expect(readFileSync(file, 'utf8')).toBe('{broken');
    expect(logs).toHaveLength(2);
    expect(logs.every((message) => message.includes('read failed'))).toBe(true);
  });
  test('missing memory is an ordinary cache miss, not an error', () => {
    const logs: string[] = [];
    expect(fileSshDownMemory(root(), 60_000, Date.now, { warn: (message) => logs.push(message) }).downUntil('host')).toBeNull();
    expect(logs).toEqual([]);
  });
});
