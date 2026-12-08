import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readResOpsLedger } from './actor-ledger.js';
import { checkTailscaleHostsOnline, parseTailscaleStatus } from './host-maint.js';

describe('HQ-RETURN-LOCAL-1900-1: tailscale host-maint status checks', () => {
  test('parses tailscale JSON and verifies both target hosts online', () => {
    const dir = mkdtempSync(join(tmpdir(), 'host-maint-ts-'));
    try {
      const jsonOut = JSON.stringify({
        Self: { HostName: 'mshq', Online: true },
        Peer: {
          'node-1': { HostName: 'msb1', DNSName: 'msb1.tailnet.ts.net.', Online: true },
          'node-2': { HostName: 'gcp1', Online: false },
        },
      });
      const res = checkTailscaleHostsOnline(
        { stateRoot: dir, actor: 'OP', hosts: ['msb1', 'mshq'], nowIso: '2026-12-08T08:00:00Z' },
        { runTailscale: () => ({ status: 0, stdout: jsonOut, stderr: '' }) },
      );
      expect(res.ok).toBe(true);
      expect(res.action).toBe('tailscale-online');
      expect(res.onlineHosts).toEqual(['msb1', 'mshq']);
      expect(res.offlineHosts).toEqual([]);
      expect(res.missingHosts).toEqual([]);
      expect(readResOpsLedger(dir).entries).toMatchObject([{
        action: 'host-maint.tailscale-check',
        status: 'ok',
      }]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('fails closed on offline hosts, missing hosts, or command failure', () => {
    const dir = mkdtempSync(join(tmpdir(), 'host-maint-ts-fail-'));
    try {
      const textOut = [
        '100.122.2.14 msb1 user@ linux -',
        '100.94.110.47 mshq user@ macOS offline, last seen 2d ago',
      ].join('\n');
      expect(parseTailscaleStatus(textOut).get('msb1')).toBe(true);
      expect(parseTailscaleStatus(textOut).get('mshq')).toBe(false);

      const offlineRes = checkTailscaleHostsOnline(
        { stateRoot: dir, actor: 'OP', hosts: ['msb1', 'mshq'] },
        { runTailscale: () => ({ status: 0, stdout: textOut, stderr: '' }) },
      );
      expect(offlineRes.ok).toBe(false);
      expect(offlineRes.offlineHosts).toEqual(['mshq']);

      const errRes = checkTailscaleHostsOnline(
        { stateRoot: dir, actor: 'OP', hosts: ['msb1', 'mshq'] },
        { runTailscale: () => ({ status: 1, stdout: '', stderr: 'tailscaled stopped' }) },
      );
      expect(errRes.ok).toBe(false);
      expect(errRes.missingHosts).toEqual(['msb1', 'mshq']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
