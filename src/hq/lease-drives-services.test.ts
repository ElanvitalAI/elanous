import { testSystemUnitRetirement } from './legacy-telegram-retirement.fixture.js';
// HQ-LEASE-DRIVES-SERVICES (0.4.3 P0) —
//   - Lease acquisition starts HQ launchd services (postoffice · nexus · train-manager · telegram)
//   - Lease loss / release / expiry boots them out automatically (telegram first; plists preserved)
//   - Synthetic primary <-> standby transfer proves: 0 double-writes, 0 double Telegram polling, heartbeat auto-bootout on returning HQ
import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { hqHeartbeat, hqLease } from './hq.js';
import { decideAcquire, fileLeaseStore, parseLease, serializeLease, type SshRunner } from './lease.js';
import {
  hqLeaseDrivenServices,
  reconcileHqLeaseServices,
  sshServiceController,
  transferHq,
  type HqServiceController,
  type TransferDeps,
} from './transfer.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

const PRIMARY_HOST = 'hq-primary';
const STANDBY_HOST = 'hq-standby';

interface SyntheticCluster {
  readonly running: Map<string, Set<string>>;
  readonly plists: Map<string, Set<string>>;
  readonly events: Array<{ at: number; host: string; action: 'bootstrap' | 'bootout'; label: string }>;
  peakWriters: number;
  peakTelegramPollers: number;
  readonly controller: HqServiceController;
  failBootstrap?: (host: string, label: string) => string | null;
}

function createSyntheticCluster(hosts: readonly string[], initialActiveHost: string): SyntheticCluster {
  const running = new Map<string, Set<string>>();
  const plists = new Map<string, Set<string>>();
  for (const h of hosts) {
    running.set(h, new Set(h === initialActiveHost ? [...hqLeaseDrivenServices] : []));
    plists.set(h, new Set([...hqLeaseDrivenServices]));
  }
  const events: SyntheticCluster['events'] = [];
  let seq = 0;

  const cluster: SyntheticCluster = {
    running,
    plists,
    events,
    peakWriters: 0,
    peakTelegramPollers: 0,
    controller: {
      retireLegacyTelegram(host) { running.get(host)?.delete('ai.elanous.tg-op-bot'); return { ok: true, detail: 'retired' }; },
      isLoaded(host, label) {
        return running.get(host)?.has(label) ?? false;
      },
      plistExists(host, label) {
        return plists.get(host)?.has(label) ?? false;
      },
      bootstrap(host, label) {
        const failReason = cluster.failBootstrap?.(host, label) ?? null;
        if (failReason) return { ok: false, detail: failReason };
        if (!plists.get(host)?.has(label)) return { ok: false, detail: `plist missing: ${label}` };
        running.get(host)!.add(label);
        seq += 1;
        events.push({ at: seq, host, action: 'bootstrap', label });
        observeConcurrency();
        return { ok: true, detail: 'bootstrapped' };
      },
      bootout(host, label) {
        running.get(host)!.delete(label);
        // Plist intentionally kept intact (HQ-STANDBY-SWITCH §3 A3-1).
        seq += 1;
        events.push({ at: seq, host, action: 'bootout', label });
        observeConcurrency();
        return { ok: true, detail: 'booted-out' };
      },
    },
  };

  function observeConcurrency() {
    let activeWriters = 0;
    let activeTelegram = 0;
    for (const set of running.values()) {
      if (set.has('com.elanous.postoffice') || set.has('com.elanous.nexus') || set.has('com.elanous.train-manager')) {
        activeWriters += 1;
      }
      if (set.has('com.elanous.telegram')) {
        activeTelegram += 1;
      }
    }
    if (activeWriters > cluster.peakWriters) cluster.peakWriters = activeWriters;
    if (activeTelegram > cluster.peakTelegramPollers) cluster.peakTelegramPollers = activeTelegram;
  }

  observeConcurrency();
  return cluster;
}

function buildTransferFixture(cluster: SyntheticCluster) {
  const dir = mkdtempSync(join(tmpdir(), 'hq-lease-services-'));
  temps.push(dir);
  const now = 1_796_000_000;
  const store = fileLeaseStore(join(dir, 'arbiter', 'lease.json'), () => now);
  store.cas(null, serializeLease({
    holder: PRIMARY_HOST,
    generation: 1,
    acquiredAt: now,
    renewedAt: now,
    ttlSeconds: 1500, // 출처: src/hq/lease.ts (DEFAULT_TTL_SECONDS)
  }));

  const helper = join(dir, 'fence.ts');
  writeFileSync(helper, `import { hqFenceRun } from ${JSON.stringify(pathToFileURL(join(import.meta.dir, 'hq.ts')).href)};
import { fileLeaseStore } from ${JSON.stringify(pathToFileURL(join(import.meta.dir, 'lease.ts')).href)};
import { join } from 'node:path';
const root = process.env.HQ_TEST_ROOT!;
const host = process.env.HQ_TEST_HOST!;
process.exit(hqFenceRun('cron', process.argv.slice(7), {
  config: { arbiter: 'local' }, store: fileLeaseStore(join(root, 'arbiter', 'lease.json'), () => ${now}),
  hostPath: join(root, host + '.host'), localPath: join(root, host + '.local'),
  seenPath: join(root, host + '.seen'), now: () => ${now}, log: () => {},
}));
`);
  for (const alias of [PRIMARY_HOST, STANDBY_HOST]) writeFileSync(join(dir, `${alias}.host`), `${alias}\n`);
  const shim = join(dir, 'elanous');
  writeFileSync(shim, `#!/bin/sh\nexec "${process.execPath}" "${helper}" "$@"\n`);
  chmodSync(shim, 0o700);

  const run: SshRunner = (host, script) => {
    const current = store.read();
    const record = parseLease(current.raw);
    if (script.includes('python3 -')) return { status: 0, stdout: `${host}\n`, stderr: '' };
    if (script.includes('fence-audit --json')) {
      return { status: 0, stdout: '*/10 * * * * elanous hq heartbeat\n* * * * * elanous hq fence --role cron -- echo ok\n---HQ-AUDIT---\n[]\n', stderr: '' };
    }
    if (script.startsWith('elanous hq fence --role cron --')) {
      const r = spawnSync('bash', ['-c', script], {
        encoding: 'utf8',
        cwd: dir,
        env: { ...process.env, PATH: `${dir}:${process.env.PATH ?? ''}`, HQ_TEST_ROOT: dir, HQ_TEST_HOST: host },
      });
      return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
    }
    if (script.includes('lease release')) {
      const match = script.match(/--expected-holder '([^']+)' --expected-generation (\d+)/);
      const released = hqLease('release', {
        config: { hostName: host }, store,
        hostPath: join(dir, `${host}.host`), localPath: join(dir, `${host}.local`), seenPath: join(dir, `${host}.seen`), log: () => {},
      }, match ? { expectedHolder: match[1]!, expectedGeneration: Number(match[2]) } : {});
      return released.ok
        ? { status: 0, stdout: JSON.stringify(released), stderr: '' }
        : { status: 2, stdout: '', stderr: released.reason };
    }
    if (script.includes('lease acquire')) {
      const decision = decideAcquire(record, host, now);
      if (!decision.ok || !store.cas(current.raw, serializeLease(decision.next))) return { status: 2, stdout: '', stderr: 'refused' };
      return { status: 0, stdout: JSON.stringify({ ok: true, record: decision.next }), stderr: '' };
    }
    throw new Error(`unexpected ssh script: ${script}`);
  };

  const deps: TransferDeps = {
    store,
    run,
    journalDir: join(dir, 'journal'),
    home: PRIMARY_HOST,
    standby: STANDBY_HOST,
    mirrorCheck: () => ({ ok: true, measurement: 'mirror tag=t1 age=30s<=1800s dbs=5/5 lint=0' }),
    reallocatePools: () => 2, // 출처: 내부 문서 `HQ-STANDBY-SWITCH`
    returnSync: () => ({ ok: true, measurement: 'return-snapshot=t1 dbs=5 paths=11 -> return-sync=t1 dbs=5 paths=11' }),
    confirm: () => true,
    promote: (host) => ({ ok: true, host, apply: true, lines: [{ step: '⑤ nexus health', status: 'done', measurement: 'health=200', command: 'nexus' }] }),
    services: cluster.controller,
  };
  return { dir, now, store, deps };
}

describe('HQ-LEASE-DRIVES-SERVICES', () => {
  test('synthetic primary -> standby promote & handback auto-bootout source and auto-bootstrap target with 0 double-writes and 0 double Telegram polling', () => {
    const cluster = createSyntheticCluster([PRIMARY_HOST, STANDBY_HOST], PRIMARY_HOST);
    const fx = buildTransferFixture(cluster);

    // Promote: primary -> standby
    const promote = transferHq('promote', true, fx.deps);
    expect(promote.ok, JSON.stringify(promote.steps)).toBe(true);
    expect(parseLease(fx.store.read().raw)).toMatchObject({ holder: STANDBY_HOST, generation: 2 });
    expect([...cluster.running.get(PRIMARY_HOST)!]).toEqual([]);
    expect([...cluster.running.get(STANDBY_HOST)!]).toEqual([...hqLeaseDrivenServices]);
    // Plists preserved on primary after bootout.
    expect([...cluster.plists.get(PRIMARY_HOST)!]).toEqual([...hqLeaseDrivenServices]);

    // Verify exact ordering: primary stops telegram FIRST before standby bootstraps postoffice -> nexus -> train-manager -> telegram.
    const promoteEvents = cluster.events.map((e) => `${e.host}:${e.action}:${e.label}`);
    expect(promoteEvents).toEqual([
      `${PRIMARY_HOST}:bootout:com.elanous.telegram`,
      `${PRIMARY_HOST}:bootout:com.elanous.train-manager`,
      `${PRIMARY_HOST}:bootout:com.elanous.nexus`,
      `${PRIMARY_HOST}:bootout:com.elanous.postoffice`,
      `${STANDBY_HOST}:bootstrap:com.elanous.postoffice`,
      `${STANDBY_HOST}:bootstrap:com.elanous.nexus`,
      `${STANDBY_HOST}:bootstrap:com.elanous.train-manager`,
      `${STANDBY_HOST}:bootstrap:com.elanous.telegram`,
    ]);
    expect(cluster.peakWriters).toBe(1);
    expect(cluster.peakTelegramPollers).toBe(1);

    // Handback: standby -> primary
    const handback = transferHq('handback', true, fx.deps);
    expect(handback.ok, JSON.stringify(handback.steps)).toBe(true);
    expect(parseLease(fx.store.read().raw)).toMatchObject({ holder: PRIMARY_HOST, generation: 3 });
    expect([...cluster.running.get(STANDBY_HOST)!]).toEqual([]);
    expect([...cluster.running.get(PRIMARY_HOST)!]).toEqual([...hqLeaseDrivenServices]);
    expect(cluster.peakWriters).toBe(1);
    expect(cluster.peakTelegramPollers).toBe(1);
  }, 30_000); // 출처: 내부 문서 `HQ-STANDBY-SWITCH` (two full promote+handback cycles under load)

  test('returning old HQ heartbeat detects lease loss and boots out all 4 services automatically', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hq-hb-services-'));
    temps.push(dir);
    const now = 1_796_000_000;
    const store = fileLeaseStore(join(dir, 'lease.json'), () => now);
    store.cas(null, serializeLease({
      holder: STANDBY_HOST,
      generation: 4, // 출처: 내부 문서 `HQ-STANDBY-SWITCH`
      acquiredAt: now,
      renewedAt: now,
      ttlSeconds: 1500, // 출처: src/hq/lease.ts
    }));

    // Simulate primary rebooting with macOS LaunchAgents auto-loaded while standby holds the lease.
    const cluster = createSyntheticCluster([PRIMARY_HOST, STANDBY_HOST], PRIMARY_HOST);
    cluster.running.set(STANDBY_HOST, new Set([...hqLeaseDrivenServices]));

    const hb = hqHeartbeat({
      config: { hostName: PRIMARY_HOST, standby: STANDBY_HOST },
      store,
      probe: { ping: () => true, health: () => true },
      hostPath: join(dir, 'primary.host'),
      localPath: join(dir, 'primary.local'),
      seenPath: join(dir, 'primary.seen'),
      now: () => now,
      log: () => {},
      serviceController: cluster.controller,
    });
    expect(hb.outcome).toBe('standby');
    expect([...cluster.running.get(PRIMARY_HOST)!]).toEqual([]);
    expect([...cluster.running.get(STANDBY_HOST)!]).toEqual([...hqLeaseDrivenServices]);
    // Telegram booted out first on the returning old HQ.
    expect(cluster.events[0]).toMatchObject({ host: PRIMARY_HOST, action: 'bootout', label: 'com.elanous.telegram' });
  });

  test('fail-closed: if nexus fails to bootstrap on target, telegram is never started and transfer reports failed', () => {
    const cluster = createSyntheticCluster([PRIMARY_HOST, STANDBY_HOST], PRIMARY_HOST);
    cluster.failBootstrap = (host, label) => (host === STANDBY_HOST && label === 'com.elanous.nexus' ? 'port 31416 busy' : null);
    const fx = buildTransferFixture(cluster);

    const res = transferHq('promote', true, fx.deps);
    expect(res.ok).toBe(false);
    expect(res.steps.find((s) => s.step === '⑧b bootstrap target services')?.status).toBe('failed');
    expect(cluster.running.get(STANDBY_HOST)!.has('com.elanous.postoffice')).toBe(true);
    expect(cluster.running.get(STANDBY_HOST)!.has('com.elanous.nexus')).toBe(false);
    expect(cluster.running.get(STANDBY_HOST)!.has('com.elanous.train-manager')).toBe(false);
    expect(cluster.running.get(STANDBY_HOST)!.has('com.elanous.telegram')).toBe(false);
    expect(cluster.peakTelegramPollers).toBe(1);
  });

  test('sshServiceController builds valid launchctl print/bootstrap/bootout commands and refuses invalid labels', () => {
    const observed: Array<{ host: string; script: string }> = [];
    const ctrl = sshServiceController((host, script) => {
      observed.push({ host, script });
      const isStatusProbe = script.includes('launchctl print') && !script.includes('bootstrap') && !script.includes('bootout');
      return { status: isStatusProbe ? 1 : 0, stdout: 'ok', stderr: '' };
    });
    const res = reconcileHqLeaseServices({
      host: STANDBY_HOST,
      lease: { holder: STANDBY_HOST, generation: 2, acquiredAt: 100, renewedAt: 100, ttlSeconds: 1500 }, // 출처: src/hq/lease.ts
      now: 120, // 출처: src/hq/lease.ts
      controller: ctrl,
    });
    expect(res.ok).toBe(true);
    expect(observed.some((c) => c.host === STANDBY_HOST && c.script.includes('launchctl bootstrap') && c.script.includes('com.elanous.telegram'))).toBe(true);
    expect(() => ctrl.bootout(STANDBY_HOST, 'bad; rm -rf /')).toThrow('invalid launchd label');
  });

  test('service controller executes OS-specific startup and propagates missing declarations and startup failure', () => {
    const home = mkdtempSync(join(tmpdir(), 'hq-service-start-'));
    temps.push(home);
    const bin = join(home, 'bin');
    mkdirSync(bin);
    const executable = (name: string, body: string) => {
      const path = join(bin, name);
      writeFileSync(path, `#!/bin/sh\n${body}\n`);
      chmodSync(path, 0o755);
    };
    const run: SshRunner = (_host, script) => {
      const result = spawnSync('bash', ['-c', script], { env: { ...process.env, HOME: home, PATH: `${bin}:/usr/bin:/bin` }, encoding: 'utf8' });
      return { status: result.status, stdout: result.stdout, stderr: result.stderr };
    };
    const controller = sshServiceController(run);
    const label = 'com.elanous.nexus';
    for (const [os, directory, extension, manager] of [
      ['Linux', '.config/systemd/user', 'service', 'systemctl'],
      ['Darwin', 'Library/LaunchAgents', 'plist', 'launchctl'],
    ] as const) {
      executable('uname', `echo ${os}`);
      executable(manager, 'case "$*" in *is-active*|*print*) exit 1 ;; *) echo startup-failed >&2; exit 7 ;; esac');
      expect(controller.plistExists!('test', label)).toBe(false);
      expect(controller.bootstrap('test', label, `$HOME/Library/LaunchAgents/${label}.plist`).detail).toContain('missing');
      const dir = join(home, directory);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${label}.${extension}`), 'ELANOUS_STATE_DIR=standby');
      expect(controller.plistExists!('test', label)).toBe(true);
      const failed = controller.bootstrap('test', label, `$HOME/Library/LaunchAgents/${label}.plist`);
      expect(failed.ok).toBe(false);
      expect(failed.detail).toContain('startup-failed');
      executable(manager, 'case "$*" in *is-active*|*print*) exit 1 ;; *) exit 0 ;; esac');
      expect(controller.bootstrap('test', label, `$HOME/Library/LaunchAgents/${label}.plist`).ok).toBe(true);
    }
  });

  test('sshServiceController branches on uname in one command: Linux -> systemd --user unit, Darwin -> launchctl unchanged', () => {
    const observed: string[] = [];
    const ctrl = sshServiceController((_host, script) => {
      observed.push(script);
      return { status: 0, stdout: '', stderr: '' };
    });
    ctrl.isLoaded('gcp1', 'com.elanous.nexus');
    ctrl.plistExists!('gcp1', 'com.elanous.nexus');
    ctrl.bootstrap('gcp1', 'com.elanous.nexus', '$HOME/Library/LaunchAgents/com.elanous.nexus.plist');
    ctrl.bootout('gcp1', 'com.elanous.nexus');
    expect(observed).toHaveLength(4); // one round trip per call — no separate OS probe
    for (const script of observed) {
      expect(script.startsWith('case "$(uname -s)" in Linux) ')).toBe(true);
      expect(script).toContain(' ;; *) ');
      expect(script.endsWith(' ;; esac')).toBe(true);
    }
    const [isLoaded, unitExists, bootstrap, bootout] = observed;
    expect(isLoaded).toContain('systemctl --user is-active --quiet "com.elanous.nexus.service"');
    expect(isLoaded).toContain('launchctl print "gui/$(id -u)/com.elanous.nexus" >/dev/null 2>&1');
    expect(unitExists).toContain('test -f "$HOME/.config/systemd/user/com.elanous.nexus.service"');
    expect(unitExists).toContain('test -f "$HOME/Library/LaunchAgents/com.elanous.nexus.plist"');
    expect(bootstrap).toContain('echo "unit missing: com.elanous.nexus" >&2; exit 2;');
    expect(bootstrap).toContain('systemctl --user start "com.elanous.nexus.service"');
    expect(bootstrap).toContain('launchctl bootstrap "gui/$(id -u)" "$plist"');
    expect(bootstrap).toContain('plist="$HOME/Library/LaunchAgents/com.elanous.nexus.plist"');
    expect(bootout).toContain('systemctl --user stop "com.elanous.nexus.service"');
    expect(bootout).not.toContain('systemctl --user disable');
    expect(bootout).toContain('launchctl bootout "gui/$(id -u)/com.elanous.nexus"');
    expect(bootout.match(/already-stopped/g)).toHaveLength(2);
    expect(() => ctrl.isLoaded('gcp1', 'x$(reboot)')).toThrow('invalid launchd label');
  });
});

testSystemUnitRetirement();
