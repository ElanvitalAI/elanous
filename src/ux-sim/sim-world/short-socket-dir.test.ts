// SIM-RECEIPT-INFRA-ERROR-BLOCKS-SIGN — a unix socket really binds in the short dir on both an OS with /proc and one without.
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { shortSocketDir } from '../world.js';

const listen = async (path: string) => { const s = createServer(); await new Promise<void>((res, rej) => { s.once('error', rej); s.listen(path, res); }); await new Promise<void>(res => s.close(() => res())); };

describe('shortSocketDir', () => {
  test('no /proc (darwin): an elanous-simsock-* temp dir that a socket binds in, removed on close', async () => {
    const universe = mkdtempSync(join(tmpdir(), 'ssd-'));
    const short = shortSocketDir(universe, 'ssdt', join(universe, 'no-proc'));
    try {
      expect(short.dir.includes('/elanous-simsock-ssdt-')).toBe(true);
      expect(short.dir.startsWith('/proc')).toBe(false);
      // source: #42817 — Darwin sockaddr_un sun_path capacity is 104 bytes, including the terminating NUL.
      expect(short.dir.length + '/els.sock'.length).toBeLessThan(104);
      await listen(join(short.dir, 'els.sock'));
    } finally { short.close(); rmSync(universe, { recursive: true, force: true }); }
    expect(existsSync(short.dir)).toBe(false);
  });
  test.skipIf(!existsSync('/proc/self/fd'))('closes the universe descriptor when mkdir fails', () => {
    const universe = mkdtempSync(join(tmpdir(), 'ssd-'));
    const fakeProc = join(universe, 'proc');
    mkdirSync(join(fakeProc, 'self', 'fd'), { recursive: true });
    writeFileSync(join(fakeProc, String(process.pid)), 'not a directory');
    const openUniverseDescriptors = () => readdirSync('/proc/self/fd').filter(fd => {
      try { return readlinkSync(join('/proc/self/fd', fd)) === universe; } catch { return false; }
    }).length;
    try {
      const before = openUniverseDescriptors();
      expect(() => shortSocketDir(universe, 'ssdt', fakeProc)).toThrow();
      expect(openUniverseDescriptors()).toBe(before);
    } finally { rmSync(universe, { recursive: true, force: true }); }
  });
  test.skipIf(!existsSync('/proc/self/fd'))('with /proc (linux): a /proc/<pid>/fd alias of the universe that a socket binds in', async () => {
    const universe = mkdtempSync(join(tmpdir(), 'ssd-'));
    const short = shortSocketDir(universe, 'ssdt');
    try {
      expect(short.dir.startsWith(`/proc/${process.pid}/fd/`)).toBe(true);
      await listen(join(short.dir, 'els.sock'));
    } finally { short.close(); rmSync(universe, { recursive: true, force: true }); }
  });
});
