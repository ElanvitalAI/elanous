// SIM-WORLD supervisors · HQ-MOVE-SERVICES-ON-STANDBY (0.4.3 P0 · OP):
// Proves full transfer (promote) -> handback round-trip in a test universe: standby installs
// 4 inactive `.elanous-hqstate` service plists, promote hands off temporary nexus (exact PID)
// before launchd bootstraps all 4 services on standby with 0 port 31416 contention, duplicate
// nexus attempt exits 0 cleanly, and handback restores all 4 services on primary with 0 overlap.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { decideAcquire, decideRelease, fileLeaseStore, parseLease, serializeLease, type SshRunner } from '../../../hq/lease.js';
import {
  defaultHqNexusPort, handoffPromoteNexusToLaunchd, resolveNexusPortOwnership,
} from '../../../hq/standby-services.js';
import { hqLeaseDrivenServices, transferHq, type HqServiceController } from '../../../hq/transfer.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

async function sceneHqMoveServicesOnStandby(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const dir = join(ctx.universeRoot, `hq-move-services-s${seed}`);
  mkdirSync(dir, { recursive: true });
  const primary = `hq-primary-${seed}`;
  const standby = `hq-standby-${seed}`;
  const ttlSeconds = 1500; // 출처: 내부 문서 `CONDUCTOR` (lease TTL)
  let nowSec = 1_796_000_000 + seed * 100;

  const store = fileLeaseStore(join(dir, 'arbiter', 'lease.json'), () => nowSec);
  store.cas(null, serializeLease({ holder: primary, generation: 1, acquiredAt: nowSec, renewedAt: nowSec, ttlSeconds }));

  const plists: Record<string, Set<string>> = {
    [primary]: new Set(hqLeaseDrivenServices),
    [standby]: new Set(),
  };
  const running: Record<string, Set<string>> = {
    [primary]: new Set(hqLeaseDrivenServices),
    [standby]: new Set(),
  };
  let promoteNexusPid: number | null = null;
  let launchdNexusPid: number | null = null;
  let portConflicts = 0;

  const controller: HqServiceController = {
    isLoaded: (host, label) => running[host]?.has(label) ?? false,
    plistExists: (host, label) => plists[host]?.has(label) ?? false,
    bootstrap: (host, label) => {
      if (!plists[host]?.has(label)) return { ok: false, detail: `plist missing: ${label}` };
      if (label === 'com.elanous.nexus' && host === standby) {
        if (promoteNexusPid !== null) {
          portConflicts += 1;
          return { ok: false, detail: `EADDRINUSE port ${defaultHqNexusPort}` };
        }
        launchdNexusPid = 8000 + seed;
      }
      running[host]!.add(label);
      return { ok: true, detail: 'bootstrapped' };
    },
    bootout: (host, label) => {
      if (label === 'com.elanous.nexus' && host === standby) launchdNexusPid = null;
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
      const acq = decideAcquire(parseLease(curRaw), host, nowSec, ttlSeconds);
      if (!acq.ok || !store.cas(curRaw, serializeLease(acq.next))) return { status: 1, stdout: '', stderr: 'acquire failed' };
      return { status: 0, stdout: JSON.stringify({ ok: true, record: { holder: host, generation: acq.next.generation } }), stderr: '' };
    }
    if (cmd.includes('HQ_FENCE_ALLOWED')) {
      const cur = parseLease(store.read().raw);
      if (cur && cur.holder === host && cur.renewedAt > 0) return { status: 0, stdout: `HQ_FENCE_ALLOWED:${cur.generation}\n`, stderr: '' };
      return { status: 0, stdout: 'HQ_FENCE_SKIPPED\n', stderr: '' };
    }
    if (cmd.includes('nexus-promote.pid')) {
      const pid = promoteNexusPid;
      promoteNexusPid = null;
      return { status: 0, stdout: pid ? `promote-nexus=stopped pid=${pid}\n` : 'promote-nexus=absent\n', stderr: '' };
    }
    return { status: 0, stdout: 'ok\n', stderr: '' };
  };

  const deps = {
    store,
    run,
    home: primary,
    standby,
    confirm: () => true,
    journalDir: join(dir, 'journals'),
    mirrorCheck: () => ({ ok: true, measurement: 'mirror ok' }),
    reallocatePools: () => 2,
    returnSync: () => ({ ok: true, measurement: 'return-sync ok' }),
    services: controller,
    promote: (host: string) => {
      promoteNexusPid = 7000 + seed;
      return { ok: true, apply: true, host, lines: [{ step: '⑤ nexus health', status: 'done' as const, measurement: `health=200 port=${defaultHqNexusPort}`, command: 'nexus' }] };
    },
    ensureStandbyPlists: (host: string) => {
      for (const l of hqLeaseDrivenServices) plists[host]!.add(l);
      return { ok: true, measurement: `host=${host} installed=4 (inactive)` };
    },
    handoffPromoteNexus: (host: string) => handoffPromoteNexusToLaunchd(host, run),
  };

  // Phase 1: promote (primary -> standby)
  const promoted = transferHq('promote', true, deps);
  if (!promoted.ok) return fail('promote-failed', `seed ${seed}: ${JSON.stringify(promoted.steps.at(-1))}`);
  if (running[standby]!.size !== 4 || running[primary]!.size !== 0) {
    return fail('standby-services-count', `seed ${seed}: standby=${running[standby]!.size} primary=${running[primary]!.size}`);
  }
  if (portConflicts !== 0 || promoteNexusPid !== null) {
    return fail('port-contention-on-promote', `seed ${seed}: conflicts=${portConflicts} promotePid=${promoteNexusPid}`);
  }

  // Phase 2: duplicate nexus launch while healthy launchd nexus holds 31416 -> exit 0 cleanly, 0 conflict
  const dupProbe = resolveNexusPortOwnership({
    port: defaultHqNexusPort,
    listenerPid: launchdNexusPid,
    healthOk: true,
    selfPid: 9000 + seed,
  });
  if (dupProbe.action !== 'exit-zero-already-held' || dupProbe.exitCode !== 0 || dupProbe.portConflict) {
    return fail('duplicate-nexus-not-exit-zero', `seed ${seed}: ${JSON.stringify(dupProbe)}`);
  }

  // Phase 3: handback (standby -> primary)
  const back = transferHq('handback', true, deps);
  if (!back.ok) return fail('handback-failed', `seed ${seed}: ${JSON.stringify(back.steps.at(-1))}`);
  const primaryAfter: number = running[primary]!.size;
  const standbyAfter: number = running[standby]!.size;
  if (primaryAfter !== 4 || standbyAfter !== 0 || portConflicts !== 0) {
    return fail('handback-services-mismatch', `seed ${seed}: primary=${primaryAfter} standby=${standbyAfter} conflicts=${portConflicts}`);
  }

  ctx.recorder.event('sup:hq-move-services-on-standby', {
    seed,
    standbyStarted: 4,
    primaryRestored: 4,
    portConflicts,
    dupExitCode: dupProbe.exitCode,
  });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'HQ-MOVE-SERVICES-ON-STANDBY',
    title: 'HQ-MOVE-SERVICES-ON-STANDBY: transfer -> handback boots all 4 HQ services on standby then primary with 0 port 31416 contention',
    run: sceneHqMoveServicesOnStandby,
  },
];
