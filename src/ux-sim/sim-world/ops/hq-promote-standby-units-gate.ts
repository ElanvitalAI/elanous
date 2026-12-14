import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { checkPromotionMirror, installStandbyServiceUnits, promoteHq, type PromoteRunner } from '../../../hq/promote.js';
import { decideAcquire, decideRelease, serializeLease, type LeaseRecord } from '../../../hq/lease.js';
import { hqLeaseDrivenServices, transferHq } from '../../../hq/transfer.js';
import type { SimWorldScenario } from '../types.js';

const id = 'HQ-PROMOTE-STANDBY-UNITS-GATE';

function fakeRemote(mode: 'blocked' | 'install' | 'ready', target: string, home: string, source = target) {
  const units = new Set<string>();
  let writes = 0;
  let leaseCalls = 0;
  const now = 100;
  let lease: LeaseRecord = { holder: source, generation: 7, acquiredAt: now, renewedAt: now, ttlSeconds: 300 };
  const actions: string[] = [];
  const runner: PromoteRunner = {
    lease() {
      leaseCalls++;
      return { holder: lease.holder, generation: lease.generation, expired: false };
    },
    run(host, script) {
      const reply = (stdout = '', status = 0) => ({ status, stdout, stderr: status ? 'fake runner failure' : '' });
      if (script.includes('fence-audit --json')) return reply('*/10 * * * * elanous hq heartbeat\n* * * * * elanous hq fence --role cron -- echo ok\n---HQ-AUDIT---\n[]\n');
      if (script.startsWith('elanous hq fence --role cron')) {
        return reply(host === lease.holder ? `HQ_FENCE_ALLOWED:${lease.generation}` : 'HQ_FENCE_SKIPPED');
      }
      if (script.startsWith('elanous hq lease ')) {
        const release = script.includes('lease release');
        actions.push(release ? 'release' : 'acquire');
        const decision = release ? decideRelease(lease, host) : decideAcquire(lease, host, now);
        if (!decision.ok) return reply(decision.reason, 1);
        lease = decision.next;
        return reply(JSON.stringify({ ok: true, record: lease }));
      }
      if (script.startsWith('python3 -')) return reply(host);
      const label = script.match(/com\.elanous\.[\w-]+\.service/)?.[0] ?? '';
      if (script.includes('unsupported service platform') || (label && script.startsWith('test -f'))) {
        return reply('', mode === 'ready' || units.has(label) ? 0 : 1);
      }
      if (script.includes('uname -s')) return reply(`${home}\nLinux`);
      if (script.startsWith('mkdir -p') && label) {
        writes++;
        actions.push('install');
        if (mode === 'blocked') return reply('', 1);
        units.add(label);
        return reply();
      }
      if (script.includes('hq promote --help')) return reply(`host=${target}`);
      if (script.includes('HQ_PROMOTE_MAX_AGE_SECONDS=')) {
        return reply('{"ok":true,"tag":"20261214-111900","ageSeconds":120,"stale":false,"dbs":5,"dbsOk":5,"bad":[],"lint":0}');
      }
      if (script.includes('HQ_PROMOTE_MIRROR_TAG=')) return reply('promotion files=3 bytes=12B mirror=20261214-111900');
      if (script.includes("config['hq'] = hq")) return reply(`hq.hostName=${target}`);
      if (script.includes('nexus run')) return reply('health=200 port=31416 pid=42 listener_pid=42');
      if (script.includes('steward mode rescue')) return reply('{"mode":"rescue"}');
      if (script.includes('port=31416 available')) return reply('port=31416 available');
      return reply('ok');
    },
  };
  return {
    runner, actions, now, readLease: () => serializeLease(lease),
    get leaseCalls() { return leaseCalls; }, get writes() { return writes; },
  };
}

function runPlannedPromotion(mode: 'blocked' | 'install' | 'ready', root: string) {
  const source = 'host-a';
  const target = 'host-b';
  const remote = fakeRemote(mode, target, root, source);
  const { actions, runner } = remote;
  const running = new Map<string, Set<string>>([[source, new Set(hqLeaseDrivenServices)], [target, new Set()]]);
  const result = transferHq('promote', true, {
    home: source, standby: target, journalDir: join(root, `transfer-${mode}`),
    store: {
      read: () => ({ raw: remote.readLease(), now: remote.now }),
      cas: () => { throw new Error('lease mutations must use the remote commands'); },
    },
    run: runner.run,
    confirm: () => true,
    mirrorCheck: host => checkPromotionMirror(host, runner),
    ensureStandbyPlists: host => installStandbyServiceUnits(host, runner.run),
    promotePlanned: (host, plannedHandoff) => {
      actions.push('promote');
      return promoteHq(host, true, runner, { checkStandbyPlists: true, plannedHandoff });
    },
    reallocatePools: () => { actions.push('pool reallocation'); return 1; },
    services: {
      plistExists: (host, label) => runner.run(host, `test -f ${label}.service`).status === 0,
      isLoaded: (host, label) => running.get(host)!.has(label),
      bootout: (host, label) => {
        actions.push('source stop');
        running.get(host)!.delete(label);
        return { ok: true, detail: 'stopped' };
      },
      retireLegacyTelegram: () => ({ ok: true, detail: 'inactive' }),
      bootstrap: (host, label) => {
        actions.push('target start');
        running.get(host)!.add(label);
        return { ok: true, detail: 'started' };
      },
    },
  });
  return { ok: result.ok, steps: result.steps, actions, writes: remote.writes };
}

function appliedBake(root: string) {
  const repo = resolve(import.meta.dir, '../../../..');
  const dir = join(root, 'bake');
  const bin = join(dir, 'bin');
  const fixtureRepo = join(dir, 'repo');
  const tools = join(dir, 'dr', 'tools');
  const trace = join(dir, 'cloud-calls');
  mkdirSync(bin, { recursive: true });
  mkdirSync(fixtureRepo, { recursive: true });
  mkdirSync(tools, { recursive: true });
  const git = (...args: string[]) => {
    const r = spawnSync('git', args, { cwd: fixtureRepo, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git fixture failed: ${args.join(' ')}`);
    return r.stdout.trim();
  };
  git('init', '-q');
  writeFileSync(join(fixtureRepo, 'fixture'), 'fixture');
  git('add', '.');
  git('-c', 'user.email=sim@example.test', '-c', 'user.name=Sim', 'commit', '-qm', 'fixture');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  const sha = git('rev-parse', 'HEAD');
  for (const name of ['dr-promote.sh', 'dr-restore.sh', 'cred-restore.sh', 'cred-smoke.sh', 'hq-cloud-services.sh', 'edge-retarget.sh', 'roster-reconcile.sh', 'cred-enum.py']) {
    writeFileSync(join(tools, name), '#!/bin/sh\nexit 0\n');
  }
  writeFileSync(join(bin, 'gcloud'), `#!/bin/bash
printf '%s\\n' "$*" >> "$SIM_CLOUD_TRACE"
case " $* " in
  *" images describe-from-family "*) echo fixture-image ;;
  *" images describe "*) echo 61000000000 ;;
  *" instances describe "*) exit 1 ;;
  *" compute ssh "*)
    case "$*" in
      *SSH-OK*) echo SSH-OK ;;
      *golden-build-guest.sh*) echo "ELN 0.4.14 fixture $SIM_SHA"; echo 'NODE v26.15.0'; echo BUILD-OK ;;
      *"hq standby-units --install"*) echo 'units 4/4' ;;
      *golden-sanitize-live.sh*) echo 'SECRET-LEFT none'; echo 'LAYOUT ok' ;;
    esac ;;
esac
`, { mode: 0o700 });
  const bake = spawnSync('bash', [join(repo, 'scripts/dr/hq-golden-bake.sh'), '--apply', '--sha', sha], {
    encoding: 'utf8', timeout: 60000,
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, DR_HQ_REPO: fixtureRepo, DR_DIR: join(dir, 'dr'),
      SIM_CLOUD_TRACE: trace, SIM_SHA: sha, DR_GCP_SA: '', ELANOUS_STATE_DIR: dir, ELANOUS_STATE_DIR_SOURCE: 'explicit' },
  });
  const receipt = JSON.parse(bake.stdout.trim().split('\n').at(-1) || '{}') as { outcome?: string; units?: string };
  return { status: bake.status, receipt, calls: existsSync(trace) ? readFileSync(trace, 'utf8') : '', stdout: bake.stdout };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id,
    title: 'Missing standby service units stop planned promotion before the lease stage',
    async run(ctx) {
      const blocked = runPlannedPromotion('blocked', ctx.universeRoot);
      ctx.recorder.event('standby.units.blocked', blocked);
      return !blocked.ok && blocked.writes === 4 && blocked.actions.every(action => action === 'install')
        ? { ok: true } : { ok: false, diff: JSON.stringify(blocked) };
    },
  },
  {
    id: `${id}-EDGES`,
    title: 'Installed and pre-existing units allow promotion, and an applied bake verifies all units',
    async run(ctx) {
      const installed = runPlannedPromotion('install', ctx.universeRoot);
      const ready = runPlannedPromotion('ready', ctx.universeRoot);
      const bake = appliedBake(ctx.universeRoot);
      const observations = { installed, ready, bake };
      ctx.recorder.event('standby.units.edges', observations);
      const order = (actions: string[]) => actions.indexOf('promote') >= 0
        && actions.indexOf('promote') < actions.indexOf('release')
        && actions.indexOf('release') < actions.indexOf('acquire')
        && actions.indexOf('acquire') < actions.indexOf('pool reallocation')
        && actions.indexOf('pool reallocation') < actions.indexOf('target start');
      return installed.ok && installed.writes === 4 && order(installed.actions)
        && installed.actions.lastIndexOf('install') < installed.actions.indexOf('source stop')
        && installed.steps.some(line => line.step === '⑧a install standby service plists' && line.status === 'done')
        && ready.ok && ready.writes === 0 && order(ready.actions)
        && bake.status === 0 && bake.receipt.outcome === 'ok' && bake.receipt.units === 'units 4/4'
        && bake.calls.indexOf('hq standby-units --install') >= 0
        && bake.calls.indexOf('hq standby-units --install') < bake.calls.indexOf('images create')
        ? { ok: true } : { ok: false, diff: JSON.stringify(observations) };
    },
  },
  {
    id: `${id}-EVENT`,
    title: 'Synthetic DR retry request refuses promotion when units cannot be written',
    async run(ctx) {
      const request = { kind: 'dr-retry', target: 'host-b', planned: true, partial: true };
      ctx.recorder.event('dr.promotion.requested', request);
      const remote = fakeRemote('blocked', request.target, ctx.universeRoot);
      const result = promoteHq(request.target, true, remote.runner, { checkStandbyPlists: true });
      const outcome = { ok: result.ok, lines: result.lines, leaseCalls: remote.leaseCalls };
      ctx.recorder.event('dr.promotion.completed', outcome);
      return !outcome.ok && outcome.leaseCalls === 0
        && outcome.lines.some(line => line.step === '⑧a standby service plists' && line.status === 'failed')
        ? { ok: true } : { ok: false, diff: JSON.stringify(outcome) };
    },
  },
];
