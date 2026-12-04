// TSC-RADIUS per-host caches follow the account home, not $HOME (the remote safe-bun wrapper swaps $HOME per gate run).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expandHome, hostHome } from './live.js';

describe('hostHome / expandHome', () => {
  test('the account home is used when the lookup answers', () => {
    expect(hostHome(() => '/home/acct')).toBe('/home/acct');
    expect(expandHome('~/.cache/elanous-tsc-dts', () => '/home/acct')).toBe('/home/acct/.cache/elanous-tsc-dts');
    expect(expandHome('~', () => '/home/acct')).toBe('/home/acct');
    expect(expandHome('/srv/abs', () => '/home/acct')).toBe('/srv/abs');
  });

  test('a failing or empty account lookup falls back to $HOME', () => {
    expect(hostHome(() => { throw new Error('no passwd entry'); })).toBe(homedir());
    expect(hostHome(() => '')).toBe(homedir());
  });

  test('SIM: a run under a throwaway $HOME still resolves the ledger and caches outside it', () => {
    const fake = mkdtempSync(join(tmpdir(), 'tsc-radius-fake-home-'));
    try {
      const live = resolve(import.meta.dir, 'live.ts');
      const r = Bun.spawnSync([process.execPath, '-e', `const m = await import(${JSON.stringify(live)}); console.log(m.expandHome('~/.cache/elanous-tsc-slots'));`], {
        env: { ...process.env, HOME: fake },
      });
      const out = r.stdout.toString().trim();
      expect(r.exitCode).toBe(0);
      expect(out.endsWith('/.cache/elanous-tsc-slots')).toBe(true);
      expect(out.startsWith(fake)).toBe(false);
    } finally {
      rmSync(fake, { recursive: true, force: true });
    }
  });
});
