import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decideAcquire, decideRelease, fileLeaseStore, parseLease, serializeLease, type SshRunner } from './lease.js';
import { promoteHq, type PromoteRunner } from './promote.js';
import {
  checkStandbyServicePlists, defaultHqNexusPort, ensureStandbyServicePlists,
  handoffPromoteNexusToLaunchd, renderStandbyServicePlist, resolveNexusPortOwnership,
  standbyHqServiceSpecs,
} from './standby-services.js';
import { hqLeaseDrivenServices, transferHq, type HqServiceController } from './transfer.js';

describe('HQ-MOVE-SERVICES-ON-STANDBY · standby plists, promote preflight, and port 31416 unification', () => {
  test('standbyHqServiceSpecs + renderStandbyServicePlist generate 4 inactive hqstate plists', () => {
    const specs = standbyHqServiceSpecs({ home: '/Users/standby' });
    expect(specs.map(s => s.label)).toEqual([...hqLeaseDrivenServices]);
    for (const spec of specs) {
      expect(spec.runAtLoad).toBe(false);
      expect(spec.environment.ELANOUS_STATE_DIR).toBe('/Users/standby/.elanous-hqstate');
      const xml = renderStandbyServicePlist(spec);
      expect(xml).toContain(`<string>${spec.label}</string>`);
      expect(xml).toContain('<key>RunAtLoad</key>\n  <false/>');
      expect(xml).toContain('<key>ELANOUS_STATE_DIR</key>\n    <string>/Users/standby/.elanous-hqstate</string>');
    }
    const nexusSpec = specs.find(s => s.label === 'com.elanous.nexus')!;
    expect(nexusSpec.programArguments).toContain(String(defaultHqNexusPort));
  });

  test('ensureStandbyServicePlists installs missing plists inactive and checkStandbyServicePlists verifies 4/4', () => {
    const files = new Map<string, string>();
    const run: SshRunner = (_host, cmd) => {
      if (cmd.startsWith('test -f ')) {
        const m = /test -f '([^']+)'/.exec(cmd);
        const path = m?.[1] ?? '';
        const content = files.get(path);
        return { status: content && content.includes('.elanous-hqstate') ? 0 : 1, stdout: '', stderr: '' };
      }
      if (cmd.includes('base64 -d >')) {
        const b64 = /printf '%s' '([^']+)'/.exec(cmd)?.[1] ?? '';
        const dest = /base64 -d > '([^']+)'/.exec(cmd)?.[1] ?? '';
        files.set(dest, Buffer.from(b64, 'base64').toString('utf8'));
        return { status: 0, stdout: '', stderr: '' };
      }
      return { status: 1, stdout: '', stderr: 'unexpected' };
    };

    const installed = ensureStandbyServicePlists({ host: 'hq-standby', home: '/Users/standby', run });
    expect(installed.ok).toBe(true);
    expect(installed.installed).toHaveLength(4);
    expect(installed.alreadyPresent).toHaveLength(0);

    const second = ensureStandbyServicePlists({ host: 'hq-standby', home: '/Users/standby', run });
    expect(second.ok).toBe(true);
    expect(second.installed).toHaveLength(0);
    expect(second.alreadyPresent).toHaveLength(4);

    const checked = checkStandbyServicePlists({
      host: 'hq-standby',
      controller: { plistExists: (_h, label) => files.has(`/Users/standby/Library/LaunchAgents/${label}.plist`) },
    });
    expect(checked.ok).toBe(true);
    expect(checked.present).toHaveLength(4);
    expect(checked.missing).toEqual([]);
  });

  test('resolveNexusPortOwnership exits 0 when healthy nexus already holds port 31416 and fails closed on foreign occupant', () => {
    expect(resolveNexusPortOwnership({ port: defaultHqNexusPort, listenerPid: null, healthOk: false })).toMatchObject({
      action: 'bind',
      exitCode: 0,
      portConflict: false,
    });
    expect(resolveNexusPortOwnership({ port: defaultHqNexusPort, listenerPid: 4201, healthOk: true, selfPid: 5500 })).toMatchObject({
      action: 'exit-zero-already-held',
      exitCode: 0,
      portConflict: false,
    });
    expect(resolveNexusPortOwnership({ port: defaultHqNexusPort, listenerPid: 9999, healthOk: false, selfPid: 5500 })).toMatchObject({
      action: 'fail-foreign-occupant',
      exitCode: 1,
      portConflict: true,
    });
  });

  test('promoteHq preflight checks standby service plists when checkStandbyPlists is enabled', () => {
    const makeRunner = (plistsPresent: boolean): PromoteRunner => ({
      lease: () => ({ holder: 'hq-standby', generation: 3, expired: false }),
      run: (_host, script) => {
        if (script.includes('index.html')) return { status: 0, stdout: 'index.html present', stderr: '' };
        if (script.includes('mcp list')) return { status: 0, stdout: 'MCP entries=2', stderr: '' };
        if (script.includes('hq promote --help')) return { status: 0, stdout: 'host=hq-standby', stderr: '' };
        if (script.includes('ELANOUS_STATE_DIR')) return { status: plistsPresent ? 0 : 1, stdout: '', stderr: '' };
        if (script.includes('HQ_PROMOTE_MAX_AGE_SECONDS=')) {
          return { status: 0, stdout: JSON.stringify({ ok: true, tag: '20261201-060000', ageSeconds: 10, stale: false, dbs: 3, dbsOk: 3, bad: [], lint: 0 }), stderr: '' };
        }
        return { status: 0, stdout: 'ok', stderr: '' };
      },
    });

    const missing = promoteHq('hq-standby', false, makeRunner(false), { checkStandbyPlists: true });
    expect(missing.lines.find(l => l.step === 'preflight standby service plists')?.status).toBe('failed');

    const ready = promoteHq('hq-standby', false, makeRunner(true), { checkStandbyPlists: true });
    expect(ready.ok).toBe(true);
    expect(ready.lines.find(l => l.step === 'preflight standby service plists')).toMatchObject({
      status: 'done',
      measurement: 'host=hq-standby plists=4/4 all present',
    });
  });

  test('transfer -> handback starts all 4 services on standby then primary with 0 port 31416 contention', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hq-standby-svc-'));
    try {
      let nowSec = 1_796_000_000;
      const store = fileLeaseStore(join(dir, 'arbiter', 'lease.json'), () => nowSec);
      store.cas(null, serializeLease({ holder: 'hq-primary', generation: 1, acquiredAt: nowSec, renewedAt: nowSec, ttlSeconds: 1500 }));

      const plists: Record<string, Set<string>> = {
        'hq-primary': new Set(hqLeaseDrivenServices),
        'hq-standby': new Set(), // missing initially -> ensureStandbyPlists installs inactive plists
      };
      const running: Record<string, Set<string>> = {
        'hq-primary': new Set(hqLeaseDrivenServices),
        'hq-standby': new Set(),
      };
      let promoteNexusPid: number | null = null;
      let portConflicts = 0;

      const controller: HqServiceController = {
        isLoaded: (host, label) => running[host]?.has(label) ?? false,
        plistExists: (host, label) => plists[host]?.has(label) ?? false,
        bootstrap: (host, label) => {
          if (!plists[host]?.has(label)) return { ok: false, detail: `plist missing: ${label}` };
          if (label === 'com.elanous.nexus' && host === 'hq-standby' && promoteNexusPid !== null) {
            portConflicts += 1;
            return { ok: false, detail: 'EADDRINUSE port 31416' };
          }
          running[host]!.add(label);
          return { ok: true, detail: 'bootstrapped' };
        },
        bootout: (host, label) => {
          running[host]!.delete(label);
          return { ok: true, detail: 'booted-out' };
        },
      };

      const run: SshRunner = (host, cmd) => {
        if (cmd.includes('hostName')) return { status: 0, stdout: `${host}\n`, stderr: '' };
        if (cmd.includes('fence-audit')) return { status: 0, stdout: '*/10 * * * * elanous hq heartbeat\n* * * * * elanous hq fence --role cron -- echo ok\n---HQ-AUDIT---\n[]\n', stderr: '' };
        if (cmd.includes('hq lease release')) {
          const curRaw = store.read().raw;
          const cur = parseLease(curRaw)!;
          const rel = decideRelease(cur, host, { holder: cur.holder, generation: cur.generation });
          if (!rel.ok || !store.cas(curRaw, serializeLease(rel.next))) return { status: 1, stdout: '', stderr: 'release failed' };
          return { status: 0, stdout: JSON.stringify({ ok: true, record: { holder: host, generation: cur.generation } }), stderr: '' };
        }
        if (cmd.includes('hq lease acquire')) {
          nowSec += 5;
          const curRaw = store.read().raw;
          const acq = decideAcquire(parseLease(curRaw), host, nowSec, 1500);
          if (!acq.ok || !store.cas(curRaw, serializeLease(acq.next))) return { status: 1, stdout: '', stderr: 'acquire failed' };
          return { status: 0, stdout: JSON.stringify({ ok: true, record: { holder: host, generation: acq.next.generation } }), stderr: '' };
        }
        if (cmd.includes('HQ_FENCE_ALLOWED')) {
          const cur = parseLease(store.read().raw);
          if (cur && cur.holder === host && cur.renewedAt > 0) return { status: 0, stdout: `HQ_FENCE_ALLOWED:${cur.generation}\n`, stderr: '' };
          return { status: 0, stdout: 'HQ_FENCE_SKIPPED\n', stderr: '' };
        }
        if (cmd.includes('nexus-promote.pid')) {
          const stopped = promoteNexusPid;
          promoteNexusPid = null;
          return { status: 0, stdout: stopped ? `promote-nexus=stopped pid=${stopped}\n` : 'promote-nexus=absent\n', stderr: '' };
        }
        return { status: 0, stdout: 'ok\n', stderr: '' };
      };

      const shared = {
        store,
        run,
        home: 'hq-primary',
        standby: 'hq-standby',
        confirm: () => true,
        journalDir: join(dir, 'journals'),
        mirrorCheck: () => ({ ok: true, measurement: 'mirror ok' }),
        reallocatePools: () => 2,
        returnSync: () => ({ ok: true, measurement: 'return-sync ok' }),
        services: controller,
        promote: (host: string) => {
          promoteNexusPid = 7777; // promote starts temporary nexus on 31416
          return { ok: true, apply: true, host, lines: [{ step: '⑤ nexus health', status: 'done' as const, measurement: 'health=200 port=31416 pid=7777', command: 'nexus' }] };
        },
        ensureStandbyPlists: (host: string) => {
          for (const l of hqLeaseDrivenServices) plists[host]!.add(l);
          return { ok: true, measurement: `host=${host} installed=4 (inactive)` };
        },
        handoffPromoteNexus: (host: string) => handoffPromoteNexusToLaunchd(host, run),
      };

      const up = transferHq('promote', true, shared);
      expect(up.ok).toBe(true);
      expect(portConflicts).toBe(0);
      expect([...running['hq-primary']!]).toEqual([]);
      expect([...running['hq-standby']!]).toEqual([...hqLeaseDrivenServices]);
      expect(promoteNexusPid).toBeNull();

      const back = transferHq('handback', true, shared);
      expect(back.ok).toBe(true);
      expect(portConflicts).toBe(0);
      expect([...running['hq-standby']!]).toEqual([]);
      expect([...running['hq-primary']!]).toEqual([...hqLeaseDrivenServices]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
