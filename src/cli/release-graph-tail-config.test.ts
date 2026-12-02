// RELEASE-GRAPH-TAIL-STEPS-FIX — the release tail's hosts are config values (대표 12-02: 0.4.4 publishes from the Linux cloud HQ gcp1).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readGraphConfig } from './release-graph-cli.js';
import { releaseRehearsalRemoteHost } from '../../scripts/release-loop/unattended-release.js';

describe('release.graph tail hosts', () => {
  test('reads pregateHost · pagesHost · railHosts next to cli · cwd', () => {
    expect(readGraphConfig({ release: { graph: { cli: 'eln', cwd: '/repo', pregateHost: 'gcp3', pagesHost: 'local', railHosts: 'local aws2 gcp3', mode: 'live' } } }))
      .toEqual({ cli: 'eln', cwd: '/repo', pregateHost: 'gcp3', pagesHost: 'local', railHosts: 'local aws2 gcp3' });
  });

  test('absent · blank · non-string values fall back to the step defaults', () => {
    expect(readGraphConfig(null)).toEqual({});
    expect(readGraphConfig({})).toEqual({});
    expect(readGraphConfig({ release: { graph: { pregateHost: '  ', pagesHost: 7, railHosts: ['local'] } } })).toEqual({});
    expect(readGraphConfig({ release: { graph: { pagesHost: ' aws2 ' } } })).toEqual({ pagesHost: 'aws2' });
  });
});

describe('release.rehearsal.remoteHost', () => {
  test('config value wins · absent / blank / unreadable = msb1', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rehearsal-remote-'));
    try {
      const cfg = join(dir, 'config.json');
      expect(releaseRehearsalRemoteHost(cfg)).toBe('msb1');
      writeFileSync(cfg, JSON.stringify({ release: { rehearsal: { remoteHost: 'aws2' } } }));
      expect(releaseRehearsalRemoteHost(cfg)).toBe('aws2');
      writeFileSync(cfg, JSON.stringify({ release: { rehearsal: { remoteHost: '' } } }));
      expect(releaseRehearsalRemoteHost(cfg)).toBe('msb1');
      writeFileSync(cfg, '{not json');
      expect(releaseRehearsalRemoteHost(cfg)).toBe('msb1');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
