import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handOffFacts, readWantedFacts } from './facts-reader.js';
import type { InstallIdentity, InstallProbe } from '../serve-upgrade-watch/index.js';

const identity = (id: string, versionDir: string): InstallIdentity => ({ id, versionDir, commit: id });

describe('facts reader install boundary', () => {
  test('a new install stops the old reader and releases its lock', async () => {
    const home = mkdtempSync(join(tmpdir(), 'facts-install-'));
    handOffFacts(home, { version: 'x', prs: [1, 2, 3], at: '' }, () => {});
    let current = identity('old', 'old-dir'), passes = 0;
    const probe: InstallProbe = { running: current, installed: () => current };
    const old = await readWantedFacts(home, () => { passes++; current = identity('new', 'new-dir'); return { asked: 4 - passes, published: 1 }; }, 60_000, probe);
    expect(passes).toBe(1);
    expect('error' in old && old.error).toBe('another build is installed');
    let next = 0;
    await readWantedFacts(home, () => { next++; return { asked: 2, published: 2 }; }, 60_000, { running: current, installed: () => current });
    expect(next).toBe(1);
  });
  test('same identity, missing probe and unreadable identity keep reading', async () => {
    for (const probe of [
      { running: identity('same', 'one'), installed: () => identity('same', 'two') },
      undefined,
      { running: identity('same', 'one'), installed: () => undefined },
      { running: identity('same', 'one'), installed: () => ({ id: 'unknown', versionDir: 'unknown' }) },
    ]) {
      const home = mkdtempSync(join(tmpdir(), 'facts-install-'));
      handOffFacts(home, { version: 'x', prs: [1, 2, 3], at: '' }, () => {});
      let passes = 0;
      await readWantedFacts(home, () => { passes++; return { asked: 4 - passes, published: 1 }; }, 60_000, probe);
      expect(passes).toBe(3);
    }
  });
});
