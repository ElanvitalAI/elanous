import { Database } from 'bun:sqlite';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hqFenceDecision, hqLease } from '../../../hq/hq.js';
import { fileLeaseStore, parseLease } from '../../../hq/lease.js';
import { checkPromotionMirror, promoteHq, type PromoteRunner } from '../../../hq/promote.js';
import { returnSyncThroughRunner, transferHq, type TransferDeps } from '../../../hq/transfer.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { openTriggerRegistry, registerTrigger, tickTriggers } from '../../../loops/trigger-registry.js';
import { collectControlStatus } from '../../../control/control-status.js';
import { arbiterTransferEvents } from '../../../hq/transfer-events.js';
import type { SimWorldScenario } from '../types.js';

async function runMailFence(ctx: Parameters<SimWorldScenario['run']>[0], verifyTransfer: boolean): ReturnType<SimWorldScenario['run']> {
    const root = join(ctx.universeRoot, 'hq-mail-fence');
    const home = (host: string) => join(root, host);
    const state = (host: string) => join(home(host), host === 'hq-home' ? '.elanous' : '.elanous-hqstate');
    const now = Math.floor(Date.now() / 1000);
    const store = fileLeaseStore(join(home(verifyTransfer ? 'arbiter' : 'hq-home'), '.elanous-hq', 'lease.json'), () => now);
    const depsOf = (host: string) => ({ config: { arbiter: 'local', hostName: host, standby: 'hq-standby', ttlSeconds: 300 }, store,
      hostPath: join(root, `${host}.host`), localPath: join(root, `${host}.local.json`), seenPath: join(root, `${host}.seen`),
      now: () => now, log: () => {}, promotionMarkerDir: join(root, `${host}.markers`),
      promote: () => { throw new Error('unexpected emergency promotion'); } });
    mkdirSync(root, { recursive: true });
    for (const host of ['hq-home', 'hq-standby']) {
      mkdirSync(join(home(host), 'bin'), { recursive: true });
      writeFileSync(join(root, `${host}.host`), `${host}\n`);
      writeFileSync(join(home(host), 'bin', 'elanous'), '#!/bin/sh\ncase "$*" in "federation lint --file "*) exit 0;; esac\nexit 9\n', { mode: 0o700 });
      // Minimal sqlite CLI device, backed by Python's real SQLite backup API.
      writeFileSync(join(home(host), 'bin', 'sqlite3'), `#!/usr/bin/env python3
import sqlite3, sys, shlex
args = sys.argv[1:]
if args[0] == '-readonly': args = args[1:]
db, cmd = args[0], args[1]
c = sqlite3.connect(db)
try:
 if cmd.startswith('.backup '):
  target = sqlite3.connect(shlex.split(cmd)[1]); c.backup(target); target.close()
 elif cmd.startswith('.restore '):
  source = sqlite3.connect(shlex.split(cmd)[1]); source.backup(c); source.close()
 else:
  statement = ''
  for ch in cmd:
   statement += ch
   if ch == ';' and sqlite3.complete_statement(statement):
    for row in c.execute(statement): print('|'.join(map(str, row)))
    statement = ''
  if statement.strip():
   for row in c.execute(statement): print('|'.join(map(str, row)))
  c.commit()
finally: c.close()
`, { mode: 0o700 });
    }
    mkdirSync(join(home('hq-home'), '.elanous-hq'), { recursive: true });
    writeFileSync(join(home('hq-home'), '.elanous-hq', 'host'), 'hq-home\n');
    mkdirSync(state('hq-home'), { recursive: true });
    writeFileSync(join(state('hq-home'), 'config.json'), JSON.stringify({ hq: { hostName: 'hq-home', arbiter: 'local', standby: 'hq-standby', ttlSeconds: 300 } }));
    mkdirSync(join(home('hq-standby'), '.elanous-hqcfg'), { recursive: true });
    writeFileSync(join(home('hq-standby'), '.elanous-hqcfg', 'config.json'), JSON.stringify({ hq: { hostName: 'hq-standby', arbiter: 'local' } }));
    mkdirSync(join(home('hq-standby'), '.elanous'), { recursive: true });
    writeFileSync(join(home('hq-standby'), '.elanous', 'config.json'), '{"host":"standby"}');
    openMsgStore(join(state('hq-home'), 'msg', 'messages.db')).close();
    mkdirSync(join(state('hq-home'), 'release'), { recursive: true });
    const features = new Database(join(state('hq-home'), 'release', 'features.sqlite'));
    features.run('create table features (id text primary key)');
    features.close();
    writeFileSync(join(state('hq-home'), 'federation.yaml'), 'version: 1\n');
    const acquired = hqLease('acquire', depsOf('hq-home'), { host: 'hq-home' });
    if (!acquired.ok) throw new Error(`initial lease: ${acquired.reason}`);
    if (verifyTransfer) {
      const marker = join(state('hq-home'), 'hq', 'WRITE-FREEZE');
      mkdirSync(join(state('hq-home'), 'hq'), { recursive: true });
      const mail = openMsgStore(join(state('hq-home'), 'msg', 'messages.db'));
      const db = openTriggerRegistry(state('hq-home'));
      try {
        const graphId = 'test-hq-trigger';
        registerTrigger(db, { graphId, file: 'test.yaml', owner: 'OP', cron: '* * * * *',
          goal: { kind: 'file-mtime', path: '{stateRoot}/never-created' }, goalDeadlineMin: 15,
          maxAttempts: 2, backoffSec: [60], cutoverAfter: 0, staleAfterMin: 10 });
        const fires: string[] = [];
        const tick = () => tickTriggers(db, { now: () => new Date('2026-12-02T08:18:10Z'),
          vars: { stateRoot: state('hq-home'), seatState: state('hq-home') },
          runGraph: async (row, _input, runId) => { fires.push(row.graphId); return { status: 'done', runId }; },
          postCard: async () => 'card', scheduleAction: async () => {},
          hqGate: () => hqFenceDecision('cron', { ...depsOf('hq-home'), localPath: join(state('hq-home'), 'hq', 'local.json') }),
        });
        writeFileSync(marker, '');
        const frozen = await tick();
        if (fires.length || !frozen.some(event => event.event === 'hq-fenced' && event.detail?.includes('write-freeze'))) {
          throw new Error('Frozen HQ trigger was admitted');
        }
        for (let i = 0; i < 6; i++) {
          try { mail.post({ from: 'OPT', to: 'OP', kind: 'report', body: `Frozen post ${i}` }); }
          catch (error) { if (String(error).includes('HQ write freeze')) continue; throw error; }
          throw new Error('Frozen local mail was accepted');
        }
        if (mail.list('OP').length !== 0) throw new Error('Frozen writes reached the mail ledger');
        unlinkSync(marker);
        await tick();
        if (fires.join() !== 'test-hq-trigger') throw new Error('Trigger did not resume after unfreeze');
        mail.post({ from: 'OPT', to: 'OP', kind: 'report', body: 'Mail resumed' });
        ctx.recorder.event('write-freeze', { paused: 6, resumed: mail.list('OP').length });
      } finally { db.close(); mail.close(); }
    }
    const mirror = join(home('hq-standby'), '.elanous-hqstate-mirror');
    mkdirSync(join(mirror, 'msg'), { recursive: true });
    copyFileSync(join(state('hq-home'), 'msg', 'messages.db'), join(mirror, 'msg', 'messages.db'));
    mkdirSync(join(mirror, 'release'), { recursive: true });
    copyFileSync(join(state('hq-home'), 'release', 'features.sqlite'), join(mirror, 'release', 'features.sqlite'));
    copyFileSync(join(state('hq-home'), 'federation.yaml'), join(mirror, 'federation.yaml'));
    writeFileSync(join(mirror, '.mirror-applied'), `${Math.floor(Date.now() / 1000)} sim\n`);
    const sh = (script: string, host: string) => {
      const r = spawnSync('bash', ['-c', script], { encoding: 'utf8', timeout: 120000, env: { ...process.env, HOME: home(host), PATH: `${join(home(host), 'bin')}:${process.env.PATH ?? '/usr/bin:/bin'}`, ELANOUS_STATE_DIR: join(home(host), '.elanous'), ELANOUS_STATE_DIR_SOURCE: 'explicit' } });
      return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? String(r.error ?? '') };
    };
    const run: TransferDeps['run'] = (host, script) => {
      if (host !== 'hq-home' && host !== 'hq-standby') return { status: 255, stdout: '', stderr: `unknown host ${host}` };
      if (script.includes("home/'.elanous-hq/host'")) return { status: 0, stdout: `${host}\n`, stderr: '' };
      if (script.includes('fence-audit --json')) return { status: 0, stdout: '*/2 * * * * elanous hq heartbeat\n* * * * * elanous hq fence --role cron -- echo ok\n---HQ-AUDIT---\n[]\n', stderr: '' };
      if (script.startsWith('elanous hq fence --role cron --')) {
        const decision = hqFenceDecision('cron', depsOf(host));
        return decision.run ? { status: 0, stdout: `HQ_FENCE_ALLOWED:${decision.generation}`, stderr: '' } : { status: 0, stdout: '', stderr: `hq fence: skip · ${decision.reason}` };
      }
      if (script.includes('lease release')) {
        const match = script.match(/--expected-holder '([^']+)' --expected-generation (\d+)/);
        const result = match ? hqLease('release', depsOf(host), { expectedHolder: match[1], expectedGeneration: Number(match[2]) }) : { ok: false as const, reason: 'missing expectation' };
        return result.ok ? { status: 0, stdout: JSON.stringify(result), stderr: '' } : { status: 2, stdout: '', stderr: result.reason };
      }
      if (script.includes('lease acquire')) {
        const result = hqLease('acquire', depsOf(host), { host });
        return result.ok ? { status: 0, stdout: JSON.stringify(result), stderr: '' } : { status: 2, stdout: '', stderr: result.reason };
      }
      const returnSource = script.match(/HQ_RETURN_SOURCE=standby-return\/(\d{8}-\d{6})\//);
      if (returnSource) script = script.replace(returnSource[0], `HQ_RETURN_SOURCE='${join(home('hq-standby'), '.elanous-hqstate-return', returnSource[1]!)}/'`);
      return sh(script, host);
    };
    const promoteRunner: PromoteRunner = {
      lease: () => { const record = parseLease(store.read().raw); return { holder: record?.holder ?? null, generation: record?.generation ?? null, expired: !record || record.renewedAt === 0 || now - record.renewedAt > record.ttlSeconds }; },
      run(host, script) {
        if (host !== 'hq-standby') return { status: 255, stdout: '', stderr: 'unexpected promotion host' };
        if (script.includes('index.html present')) return { status: 0, stdout: 'index.html present', stderr: '' };
        if (script.includes('codex mcp list')) return { status: 0, stdout: 'MCP entries=3', stderr: '' };
        if (script.includes('hq promote --help')) return { status: 0, stdout: 'host=hq-standby', stderr: '' };
        if (script.includes('promote lock held')) return { status: 0, stdout: 'port=31416 available', stderr: '' };
        if (script.includes('nexus run')) return { status: 0, stdout: 'health=200 port=31416 pid=81 listener_pid=81', stderr: '' };
        if (script.includes('steward mode rescue')) return { status: 0, stdout: '{"mode":"rescue"}', stderr: '' };
        if (script.includes('promote.lock')) return { status: 0, stdout: '', stderr: '' };
        return sh(script, host);
      },
    };
    mkdirSync(home('arbiter'), { recursive: true });
    const events = arbiterTransferEvents('local', (_host, script, input) => {
      const r = spawnSync('bash', ['-c', script], { input, encoding: 'utf8', env: { ...process.env, HOME: home('arbiter') } });
      return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
    });
    const transferDeps: TransferDeps = { store, run, ...(verifyTransfer ? { events, actor: 'operator' } : {}), confirm: () => true, home: 'hq-home', standby: 'hq-standby', journalDir: join(root, 'journal'),
      mirrorCheck: (host) => checkPromotionMirror(host, promoteRunner), promote: (host) => promoteHq(host, true, promoteRunner),
      reallocatePools: () => 0,
      returnSync: (from, to) => returnSyncThroughRunner(from, to, run, (_fromHost, ts) => `standby-return/${ts}/`),
    };
    const promoted = transferHq('promote', true, transferDeps);
    if (!promoted.ok) throw new Error(`promotion: ${JSON.stringify(promoted.steps)}`);
    const lease = parseLease(store.read().raw);
    if (lease?.holder !== 'hq-standby' || lease.renewedAt === 0) throw new Error(`unexpected promotion lease: ${JSON.stringify(lease)}`);
    if (!verifyTransfer) {
      const cliEnv = { ...process.env, HOME: home('hq-home'), ELANOUS_STATE_DIR: state('hq-home'), ELANOUS_CONFIG_DIR: undefined, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_SEAT: 'OPT', ELANOUS_TRACK: undefined };
      const probe = spawnSync('bun', ['-e', `import { setElanousConfigDir } from './src/elanous-config-dir.ts'; import { hqLocalHostName, hqFenceDecision } from './src/hq/hq.ts'; setElanousConfigDir(${JSON.stringify(state('hq-home'))}); console.log(JSON.stringify({ host: hqLocalHostName(), decision: hqFenceDecision('ledger-cli') }));`], { encoding: 'utf8', timeout: 120000, env: cliEnv });
      if (probe.status !== 0) throw new Error(`posting host probe failed: ${probe.stderr}`);
      const observed = JSON.parse(probe.stdout) as { host: string; decision: { run: boolean; holder?: string; reason: string } };
      if (observed.host !== 'hq-home' || observed.decision.holder !== 'hq-standby' || observed.decision.run) throw new Error(`posting host is not a non-holder: ${probe.stdout}`);
      ctx.recorder.event('promotion', { holder: observed.decision.holder, postingHost: observed.host, reason: observed.decision.reason });
      for (const body of ['hq-mail-fence-1', 'hq-mail-fence-2', 'hq-mail-fence-3']) {
        const post = spawnElanousSync([`--test=${state('hq-home')}`, '--config-dir', state('hq-home'), '--test-state-dir', state('hq-home'), 'msg', 'post', '--from', 'OPT', '--to', 'OP', '--kind', 'report', '--no-coalesce', '--body', body], {
          cwd: home('hq-home'), encoding: 'utf8', timeout: 120000, stateDir: state('hq-home'),
          env: cliEnv,
        });
        if (post.status !== 0) throw new Error(`msg post failed: ${JSON.stringify({ status: post.status, stdout: post.stdout, stderr: post.stderr, error: String(post.error ?? '') })}`);
      }
      const localAfterPost = openMsgStore(join(state('hq-home'), 'msg', 'messages.db'));
      let localBodies: string[];
      try { localBodies = localAfterPost.list('OP').map((message) => message.body); } finally { localAfterPost.close(); }
      ctx.recorder.event('posted', { host: 'hq-home', holder: lease.holder, count: 3, localBodies });
    }
    const handback = transferHq('handback', true, transferDeps);
    if (!handback.ok) throw new Error(`handback: ${JSON.stringify(handback.steps)}`);
    const finalLease = parseLease(store.read().raw);
    if (finalLease?.holder !== 'hq-home' || finalLease.renewedAt === 0) throw new Error(`unexpected handback lease: ${JSON.stringify(finalLease)}`);
    ctx.recorder.event('handback', { holder: finalLease.holder });
    if (verifyTransfer) {
      const rows = events.recent();
      if (rows.length !== 2 || rows[0]?.direction !== 'promote' || rows[0].from !== 'hq-home' || rows[0].to !== 'hq-standby'
        || rows[0].generation !== 2 || rows[1]?.direction !== 'handback' || rows[1].from !== 'hq-standby'
        || rows[1].to !== 'hq-home' || rows[1].generation !== 3
        || rows.some(row => row.actor !== 'operator' || !row.reason || Date.parse(row.at) !== now * 1000)) {
        throw new Error(`Unexpected arbiter history: ${JSON.stringify(rows)}`);
      }
      const status = await collectControlStatus({ readLease: () => ({ record: finalLease, ageSeconds: 0, expired: false }),
        readTransfers: events.recent, readLoops: () => { throw new Error('outside scene scope'); },
        readFreeze: () => null, readDrift: () => { throw new Error('outside scene scope'); } });
      if (status[0]?.transfer?.generation !== 3 || !status[0].text.includes('hq-standby → hq-home')) {
        throw new Error('Control status did not show the verified handback');
      }
      ctx.recorder.event('arbiter-transfer-history', { rows, status: status[0] });
      return { ok: true };
    }
    const final = openMsgStore(join(state('hq-home'), 'msg', 'messages.db'));
    let bodies: string[];
    try { bodies = final.list('OP').map((message) => message.body); } finally { final.close(); }
    const counts = {
      'hq-mail-fence-1': bodies.filter((body) => body === 'hq-mail-fence-1').length,
      'hq-mail-fence-2': bodies.filter((body) => body === 'hq-mail-fence-2').length,
      'hq-mail-fence-3': bodies.filter((body) => body === 'hq-mail-fence-3').length,
    };
    ctx.recorder.event('observed', { bodies, counts });
    const ok = counts['hq-mail-fence-1'] === 1 && counts['hq-mail-fence-2'] === 1 && counts['hq-mail-fence-3'] === 1;
    return ok ? { ok: true } : { ok: false, reason: 'handback overwrites non-HQ local mail', diff: `non-HQ mail posted during promotion survives handback: expected each of 3 literal messages exactly once; observed ${JSON.stringify(bodies)}` };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-MAIL-FENCE',
  title: 'Preserve non-HQ mail through promotion and handback',
  run: ctx => runMailFence(ctx, false),
}, {
  id: 'HQ-FREEZE-AND-ARBITER-EVENTS',
  title: 'Pause local HQ writes and show verified arbiter transfers',
  run: ctx => runMailFence(ctx, true),
}];
