import { Database } from 'bun:sqlite';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { defaultHqNexusPort } from '../../../hq/standby-services.js';
import { decideAcquire, decideRelease, serializeLease, type LeaseRecord } from '../../../hq/lease.js';
import { checkPromotionMirror, promoteHq, type PromoteRunner } from '../../../hq/promote.js';
import { transferHq } from '../../../hq/transfer.js';
import type { SimWorldScenario } from '../types.js';

const id = 'PROMOTE-MIRROR-SYMLINK';
const transient = 'land-graph/pregate-cwd/.elanous/debug/latest';
const coreDb = 'release/features.sqlite';

function sqlite(path: string) {
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  try { db.exec('CREATE TABLE fixture (value TEXT); INSERT INTO fixture VALUES ("preserved");'); }
  finally { db.close(); }
}

export function runMirrorProducer(root: string) {
  const src = join(root, 'source');
  const mirror = join(root, 'mirror');
  const standby = join(root, 'standby');
  sqlite(join(src, coreDb));
  const debug = dirname(join(src, transient));
  mkdirSync(debug, { recursive: true });
  writeFileSync(join(debug, 'regular'), 'present\n');
  symlinkSync('regular', join(src, transient));
  const oldTier = join(standby, 't2/latest/elanous');
  mkdirSync(oldTier, { recursive: true });
  symlinkSync('missing', join(oldTier, 'legacy-link'));
  const graph = join(root, 'backup-graph.json');
  writeFileSync(graph, JSON.stringify([
    { host: 'host-b', path: coreDb, tags: ['backup', 't1', 'sqlite'] },
    { host: 'host-b', path: 'land-graph', tags: ['backup', 't1', 'path'] },
  ]));
  const run = spawnSync('bash', [resolve(import.meta.dir, '../../../../scripts/hq-survival-backup.sh'), 't1'], {
    cwd: root,
    env: {
      ...process.env, HOME: root, NODE_ENV: 'test',
      HQ_BACKUP_SRC: src, HQ_BACKUP_HQ: join(root, 'hq'), HQ_BACKUP_PEER: 'host-b',
      HQ_BACKUP_GRAPH_FILE: graph, HQ_BACKUP_LOCAL_MODE: '1', HQ_BACKUP_STANDBY_ROOT: standby,
      HQ_BACKUP_STANDBY_SEAT_STATE: '', HQ_BACKUP_TAG: 'fixture-backup',
      HQ_BACKUP_MIRROR: mirror, HQ_BACKUP_WORK: join(root, 'work'), HQ_BACKUP_LEDGER: join(root, 'work/LEDGER.tsv'),
    },
    encoding: 'utf8',
  });
  return {
    status: run.status, output: run.stdout + run.stderr,
    links: existsSync(mirror) ? readdirSync(mirror, { recursive: true, withFileTypes: true }).filter(entry => entry.isSymbolicLink()).map(entry => entry.name) : null,
    regular: existsSync(join(mirror, dirname(transient), 'regular')),
    core: existsSync(join(mirror, coreDb)),
  };
}

export function runMirrorTransfer(root: string, link: 'transient' | 'forged' | 'busy') {
  const from = 'host-a';
  const to = 'host-b';
  const mirror = join(root, '.elanous-hqstate-mirror');
  const target = join(root, '.elanous-hqstate');
  const bin = join(root, 'bin');
  const now = Math.floor(Date.now() / 1000);
  let lease: LeaseRecord = { holder: from, generation: 7, acquiredAt: now, renewedAt: now, ttlSeconds: 300 };
  const mutations: string[] = [];
  const linkPath = join(mirror, link === 'forged' ? coreDb : transient);
  mkdirSync(dirname(linkPath), { recursive: true });
  sqlite(join(mirror, 'msg/messages.db'));
  if (link !== 'forged') sqlite(join(mirror, coreDb));
  symlinkSync(link === 'forged' ? '../msg/messages.db' : 'missing-run', linkPath);
  writeFileSync(join(mirror, '.mirror-applied'), `${now} fixture-mirror\n`);
  writeFileSync(join(mirror, 'federation.yaml'), 'version: 1\n');
  writeFileSync(join(mirror, 'config.redacted.json'), '{"telegram":{"enabled":false}}\n');
  mkdirSync(target);
  writeFileSync(join(target, 'previous'), 'old state');
  if (link === 'busy') writeFileSync(join(target, 'secrets.json.lock'), 'fixture holder');
  mkdirSync(bin);
  // The federation CLI runs on the remote host. Its lint result is outside the copy and handoff under test.
  writeFileSync(join(bin, 'elanous'), '#!/bin/sh\n[ "$1 $2" = "federation lint" ] && echo "[]"\n', { mode: 0o700 });
  const runner: PromoteRunner = {
    lease: () => ({ holder: lease.holder, generation: lease.generation, expired: false }),
    run(host, script) {
      const reply = (stdout: string) => ({ status: 0, stdout, stderr: '' });
      if (script.startsWith('HQ_PROMOTE_MAX_AGE_SECONDS=') || script.startsWith('HQ_PROMOTE_MIRROR_TAG=')) {
        const result = spawnSync('bash', ['-c', script], {
          env: { ...process.env, HOME: root, PATH: `${bin}:${process.env.PATH}`, NODE_ENV: 'test' },
          encoding: 'utf8',
        });
        return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? String(result.error ?? '') };
      }
      if (script.includes('local=home/')) return reply(host);
      if (script.includes('fence-audit --json')) return reply('*/10 * * * * elanous hq heartbeat\n* * * * * elanous hq fence --role cron -- echo ok\n---HQ-AUDIT---\n[]');
      if (script.startsWith('elanous hq fence ')) return reply(host === lease.holder && lease.renewedAt ? `HQ_FENCE_ALLOWED:${lease.generation}` : '');
      if (script.startsWith('elanous hq lease ')) {
        const action = script.includes('lease release') ? 'release' : 'acquire';
        mutations.push(`${action}:installed=${existsSync(join(target, coreDb)) && !existsSync(join(target, 'previous'))}`);
        const decision = action === 'release' ? decideRelease(lease, host) : decideAcquire(lease, host, now);
        if (!decision.ok) return { status: 1, stdout: '', stderr: decision.reason };
        lease = decision.next;
        return reply(JSON.stringify({ ok: true, record: lease }));
      }
      if (script.includes('hq promote --help')) return reply(`host=${to}`);
      if (script.startsWith('HQ_PROMOTE_HOST=')) return reply(`hq.hostName=${to}`);
      if (script.includes('nexus run')) return reply(`health=200 port=${defaultHqNexusPort} pid=42 listener_pid=42`);
      if (script.includes(`port=${defaultHqNexusPort} available`)) return reply(`port=${defaultHqNexusPort} available`);
      if (script.includes('steward mode rescue')) return reply('{"mode":"rescue"}');
      return reply('ok');
    },
  };
  const result = transferHq('promote', true, {
    home: from, standby: to, journalDir: join(root, 'journal'),
    store: { read: () => ({ raw: serializeLease(lease), now }), cas: () => { throw new Error('use remote lease commands'); } },
    run: runner.run, confirm: () => true, reallocatePools: () => 0,
    mirrorCheck: host => checkPromotionMirror(host, runner),
    promotePlanned: (host, plannedHandoff) => promoteHq(host, true, runner, { plannedHandoff }),
  });
  const copy = result.steps.find(step => step.step === '⑧ promotion ③ copy to promotion universe');
  const installedDb = join(target, coreDb);
  let installedRows: unknown = null;
  if (existsSync(installedDb)) {
    const db = new Database(installedDb, { readonly: true });
    try { installedRows = db.query('SELECT value FROM fixture').all(); } finally { db.close(); }
  }
  return {
    ok: result.ok, copy, mutations, holder: lease.holder, generation: lease.generation,
    previous: existsSync(join(target, 'previous')), installedRows,
    installedLink: !!lstatSync(join(target, transient), { throwIfNoEntry: false }), steps: result.steps,
  };
}

function successfulTransfer(result: ReturnType<typeof runMirrorTransfer>) {
  return result.ok && result.copy?.status === 'done' && result.copy.measurement.includes('skipped symlink 1')
    && result.mutations.join(',') === 'release:installed=true,acquire:installed=true'
    && result.holder === 'host-b' && result.generation === 8 && !result.previous && !result.installedLink
    && JSON.stringify(result.installedRows) === '[{"value":"preserved"}]';
}

function cleanMirror(result: ReturnType<typeof runMirrorProducer>) {
  return result.status === 0 && result.links?.length === 0 && result.regular && result.core;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id, title: 'Planned promotion installs the mirror before moving the lease',
    async run(ctx) {
      const blockedRoot = join(ctx.universeRoot, 'blocked');
      mkdirSync(blockedRoot);
      const installed = runMirrorTransfer(ctx.universeRoot, 'transient');
      const blocked = runMirrorTransfer(blockedRoot, 'busy');
      const produced = runMirrorProducer(ctx.universeRoot);
      const result = { installed, blocked, produced };
      ctx.recorder.event('promotion.mirror.installed', result);
      const ok = successfulTransfer(installed) && cleanMirror(produced)
        && !blocked.ok && blocked.previous && blocked.holder === 'host-a' && blocked.generation === 7 && !blocked.mutations.length
        && blocked.copy?.status === 'failed' && blocked.copy.measurement.includes('secret store is busy');
      return { ok, diff: JSON.stringify(result) };
    },
  },
  {
    id: `${id}-EDGES`, title: 'Reject a forged database link and produce a link-free mirror',
    async run(ctx) {
      const rejected = runMirrorTransfer(ctx.universeRoot, 'forged');
      const produced = runMirrorProducer(ctx.universeRoot);
      const result = { rejected, produced };
      ctx.recorder.event('promotion.mirror.edges', result);
      const ok = !rejected.ok && rejected.previous && rejected.holder === 'host-a' && rejected.generation === 7
        && !rejected.mutations.length && rejected.copy?.status === 'failed'
        && rejected.copy.measurement.includes('symlinked mirror entry: release/features.sqlite')
        && cleanMirror(produced);
      return { ok, diff: JSON.stringify(result) };
    },
  },
  {
    id: `${id}-EVENT`, title: 'A DR retry installs a mirror containing a transient link and proceeds with handoff',
    async run(ctx) {
      ctx.recorder.event('dr.promotion.requested', { planned: true, target: 'host-b', syntheticMirror: true });
      const result = runMirrorTransfer(ctx.universeRoot, 'transient');
      ctx.recorder.event('dr.promotion.completed', result);
      return { ok: successfulTransfer(result), diff: JSON.stringify(result) };
    },
  },
];
