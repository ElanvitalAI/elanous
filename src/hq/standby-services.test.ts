import { testSystemUnitRetirement } from './legacy-telegram-retirement.fixture.js';
import { describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decideAcquire, decideRelease, fileLeaseStore, parseLease, serializeLease, type SshRunner } from './lease.js';
import { promoteHq, type PromoteRunner } from './promote.js';
import {
  checkStandbyServicePlists, defaultHqNexusPort, ensureStandbyServicePlists,
  handoffPromoteNexusToLaunchd, renderStandbyServicePlist, renderStandbyServiceSystemdUnit, resolveNexusPortOwnership,
  standbyHqServiceSpecs, standbyServiceCodeFromSeatState,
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
    // DR-1213: the standby nexus service binds the production port from graphs/policies/nexus-ports.yaml (31415),
    // matching defaultHqNexusPort, and every service carries an explicit tool cwd; the post office runs `msg serve --sse`.
    expect(nexusSpec.programArguments).toContain('31415');
    expect(nexusSpec.programArguments).toContain(String(defaultHqNexusPort));
    expect(nexusSpec.programArguments).not.toContain('31416');
    for (const spec of specs) expect(spec.environment.ELANOUS_TOOL_CWD).toBe('/Users/standby/.elanous-hqstate');
    const post = specs.find(s => s.label === 'com.elanous.postoffice')!;
    expect(post.programArguments.slice(-5)).toEqual(['msg', 'serve', '--sse', '--port', '17890']);
  });

  test('ensureStandbyServicePlists installs missing plists inactive and checkStandbyServicePlists verifies 4/4', () => {
    const files = new Map<string, string>();
    const run: SshRunner = (_host, cmd) => {
      if (cmd.startsWith('test -f ')) {
        const m = /test -f '([^']+)'/.exec(cmd);
        const path = m?.[1] ?? '';
        const content = files.get(path);
        return { status: content?.includes('.elanous-hqstate') && content.includes('ELANOUS_HQ_UNIVERSE') ? 0 : 1, stdout: '', stderr: '' };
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

  test('remote preflight reads the OS-specific service declaration and rejects missing or invalid files', () => {
    const home = mkdtempSync(join(tmpdir(), 'hq-service-preflight-'));
    try {
      const bin = join(home, 'bin');
      mkdirSync(bin);
      const uname = join(bin, 'uname');
      const label = 'com.elanous.nexus';
      const run: SshRunner = (_host, command) => {
        const result = spawnSync('bash', ['-c', command], { env: { ...process.env, HOME: home, PATH: `${bin}:/usr/bin:/bin` }, encoding: 'utf8' });
        return { status: result.status, stdout: result.stdout, stderr: result.stderr };
      };
      for (const [os, dir, suffix] of [['Linux', '.config/systemd/user', 'service'], ['Darwin', 'Library/LaunchAgents', 'plist']] as const) {
        writeFileSync(uname, `#!/bin/sh\necho ${os}\n`);
        chmodSync(uname, 0o755);
        const path = join(home, dir, `${label}.${suffix}`);
        mkdirSync(join(home, dir), { recursive: true });
        expect(checkStandbyServicePlists({ host: 'test', run, services: [label] }).missing).toEqual([label]);
        writeFileSync(path, 'unrelated declaration');
        expect(checkStandbyServicePlists({ host: 'test', run, services: [label] }).ok).toBe(false);
        writeFileSync(path, 'ELANOUS_STATE_DIR=standby');
        expect(checkStandbyServicePlists({ host: 'test', run, services: [label] }).ok).toBe(true);
      }
      writeFileSync(uname, '#!/bin/sh\necho FreeBSD\n');
      expect(checkStandbyServicePlists({ host: 'test', run, services: [label] }).ok).toBe(false);
    } finally { rmSync(home, { recursive: true, force: true }); }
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
        retireLegacyTelegram: (host) => { running[host]?.delete('ai.elanous.tg-op-bot'); return { ok: true, detail: 'retired' }; },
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

  test('TRAIN-HELPER-FROM-INSTALL: Linux standby units run the installed package, never seat-state code', () => {
    const home = '/home/standby';
    const specs = standbyHqServiceSpecs({ home, platform: 'linux' });
    const installed = `${home}/.local/share/elanous/current/node_modules/elanous/`;
    for (const spec of specs) {
      expect(spec.plistPath).toBe(`${home}/.config/systemd/user/${spec.label}.service`);
      expect(standbyServiceCodeFromSeatState(spec)).toEqual([]);
      const unit = renderStandbyServiceSystemdUnit(spec);
      const execStart = unit.split('\n').find(l => l.startsWith('ExecStart='))!;
      expect(execStart).toContain(installed);
      expect(unit).not.toContain('seat-state');
      expect(unit).toContain(`Environment=ELANOUS_STATE_DIR=${home}/.elanous-hqstate`);
      expect(unit).not.toContain('[Install]'); // never enabled: the lease starts it
      expect(unit).toContain(`Environment=PATH=${home}/.bun/bin:`);
    }
    const tm = specs.find(s => s.label === 'com.elanous.train-manager')!;
    expect(renderStandbyServiceSystemdUnit(tm)).toContain(`ExecStart=/usr/bin/env bun ${installed}bin/elanous.mjs --config-dir ${home}/.elanous-hqstate loop run train-manager`);

    const handWritten = { ...tm, programArguments: ['python3', `${home}/elanous-hq/seat-state/OP/tools/train-manager.py`, '--interval', '15'] };
    expect(standbyServiceCodeFromSeatState(handWritten)).toEqual([`${home}/elanous-hq/seat-state/OP/tools/train-manager.py`]);
  });

  test('ensureStandbyServicePlists on Linux writes systemd units and upgrades pre-marker and hand-written units', () => {
    const home = '/home/standby';
    const files = new Map<string, string>();
    const tmPath = `${home}/.config/systemd/user/com.elanous.train-manager.service`;
    files.set(tmPath, [
      '# ~/.elanous -> ~/.elanous-hqstate',
      '[Service]',
      `ExecStart=/usr/bin/python3 ${home}/elanous-hq/seat-state/OP/tools/train-manager.py --interval 15`,
    ].join('\n'));
    const telegram = standbyHqServiceSpecs({ home, platform: 'linux' }).find(spec => spec.label === 'com.elanous.telegram')!;
    files.set(telegram.plistPath, renderStandbyServiceSystemdUnit(telegram).replace('Environment=ELANOUS_HQ_UNIVERSE=hqstate\n', ''));
    const cmds: string[] = [];
    const run: SshRunner = (_host, cmd) => {
      cmds.push(cmd);
      if (cmd.startsWith('test -f ')) {
        const path = /test -f '([^']+)'/.exec(cmd)?.[1] ?? '';
        const content = files.get(path) ?? '';
        const runsSeatStateCode = /(^|[ /="])seat-state\/[^ ]*\.(py|sh|mjs|js|ts)/m.test(content);
        return { status: content.includes('.elanous-hqstate') && content.includes('ELANOUS_HQ_UNIVERSE') && !runsSeatStateCode ? 0 : 1, stdout: '', stderr: '' };
      }
      if (cmd.includes('base64 -d >')) {
        const b64 = /printf '%s' '([^']+)'/.exec(cmd)?.[1] ?? '';
        const dest = /base64 -d > '([^']+)'/.exec(cmd)?.[1] ?? '';
        files.set(dest, Buffer.from(b64, 'base64').toString('utf8'));
        return { status: 0, stdout: '', stderr: '' };
      }
      return { status: 1, stdout: '', stderr: 'unexpected' };
    };

    const first = ensureStandbyServicePlists({ host: 'gcp-standby', home, run, platform: 'linux' });
    expect(first.ok).toBe(true);
    expect(first.installed).toHaveLength(4);
    expect(first.measurement).toContain('platform=linux');
    expect(cmds.filter(c => c.includes('base64 -d >')).every(c => c.includes('systemctl --user daemon-reload'))).toBe(true);
    expect([...files.keys()].some(k => k.includes('Library/LaunchAgents'))).toBe(false);
    for (const content of files.values()) expect(content).not.toContain('seat-state');
    expect(files.get(tmPath)).toContain('loop run train-manager');

    const second = ensureStandbyServicePlists({ host: 'gcp-standby', home, run, platform: 'linux' });
    expect(second.installed).toHaveLength(0);
    expect(second.alreadyPresent).toHaveLength(4);
  });
});

testSystemUnitRetirement();

test('Linux standby unit selects the operating universe with a separate login config directory', () => {
  const home = mkdtempSync(join(tmpdir(), 'hq-unit-home-'));
  try {
    mkdirSync(join(home, '.elanous'));
    const [spec] = standbyHqServiceSpecs({ home, platform: 'linux' });
    const resolveUnit = (testFlag: boolean) => spawnSync(process.execPath, ['-e', `
      import { applyCliUniverseFlags } from './src/cli/universe-flags.ts';
      import { resolveCurrentInstance } from './src/instance/current.ts';
      import { homeTestInstanceRoot } from './src/instance/resolve.ts';
      const root = process.env.ELANOUS_STATE_DIR;
      process.argv = ['bun', 'elanous', '--config-dir', root, 'telegram', 'run'];
      if (${testFlag}) process.argv.splice(2, 0, '--test=' + homeTestInstanceRoot());
      applyCliUniverseFlags();
      console.log(resolveCurrentInstance().kind);
    `], { encoding: 'utf8', env: { ...process.env, ...spec!.environment } });
    const production = resolveUnit(false);
    expect(production.status).toBe(0);
    expect(production.stdout.trim()).toBe('prod');
    const isolated = resolveUnit(true);
    expect(isolated.status).toBe(0);
    expect(isolated.stdout.trim()).toBe('test');
  } finally { rmSync(home, { recursive: true, force: true }); }
});
