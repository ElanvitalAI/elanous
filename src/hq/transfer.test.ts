import { expect, setDefaultTimeout, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { decideAcquire, fileLeaseStore, parseLease, serializeLease, sshLeaseStore, type SshRunner } from './lease.js';
import { hqLease } from './hq.js';
import { returnInstallScript, returnSnapshotScript, sshServiceController, TIER1_PATHS, transferHq, transferHostRunner, type TransferDeps } from './transfer.js';

import { runMirrorTransfer } from '../ux-sim/sim-world/ops/promote-mirror-symlink.js';

test('planned promotion refuses a symlinked core database before release or acquire', () => {
  const root = mkdtempSync(join(tmpdir(), 'hq-transfer-mirror-'));
  try {
    const result = runMirrorTransfer(root, 'forged');
    expect(result.ok, JSON.stringify(result.steps)).toBe(false);
    expect(result.copy).toMatchObject({ status: 'failed' });
    expect(result.copy?.measurement).toContain('symlinked mirror entry: release/features.sqlite');
    expect(result.mutations).toEqual([]);
    expect(result.previous).toBe(true);
    expect(result.holder).toBe('host-a');
    expect(result.generation).toBe(7);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('planned transfer uses local execution only for its own host', () => {
  const calls: string[] = [];
  const local: SshRunner = (host, command) => { calls.push(`local:${host}:${command}`); return { status: 0, stdout: 'halted', stderr: '' }; };
  const ssh: SshRunner = (host, command) => { calls.push(`ssh:${host}:${command}`); return { status: 255, stdout: '', stderr: 'Permission denied (publickey)' }; };
  const run = transferHostRunner('gcp1', local, ssh);
  expect(run('gcp1', 'halt').status).toBe(0);
  expect(run('mshq', 'halt').status).toBe(255);
  expect(calls).toEqual(['local:gcp1:halt', 'ssh:mshq:halt']);
});

// HQ-LEASE-DRIVES-SERVICES evidence run (2026-12-01 msb1): each drill spawns real bun fence subprocesses — promote+handback took >5 s
// under load and bun's default 5 s timeout killed them mid-transfer (halt «msb1: exit=null»). The evidence-run allow-list refuses
// `--timeout`, so the budget lives here.
setDefaultTimeout(30_000); // 출처: src/hq/lease-drives-services.test.ts:219 — same 30 s budget for the same subprocess drills

import { drill } from '../../test/hq-fixtures/transfer-fixture.js';

test('simulated planned transfer routes source locally without publickey failure', () => {
  const f = drill();
  try {
    const localCalls: string[] = [];
    const sshCalls: string[] = [];
    const run = transferHostRunner('mbp', (host, command, input) => {
      localCalls.push(host);
      return f.deps.run(host, command, input);
    }, (host, command, input) => {
      sshCalls.push(host);
      if (host === 'mbp') return { status: 255, stdout: '', stderr: 'Permission denied (publickey)' };
      return f.deps.run(host, command, input);
    });
    const result = transferHq('promote', false, { ...f.deps, run });
    expect(localCalls.length).toBeGreaterThan(0);
    expect(sshCalls).toContain('msb1');
    expect(sshCalls).not.toContain('mbp');
    expect(result.steps.find(step => step.step === '② host identities')).toMatchObject({ status: 'done' });
    expect(result.steps.some(step => step.step === 'halt' && step.status === 'failed')).toBe(false);
    expect(JSON.stringify(result)).not.toContain('Permission denied (publickey)');
    expect(result.ok, JSON.stringify(result)).toBe(true);
  } finally { f.cleanup(); }
});

test('applied gcp1 to mshq simulated transfer boots out source without self SSH', () => {
  const f = drill([['gcp1', 'gcp1'], ['mshq', 'mshq']]);
  try {
    const localCommands: string[] = [];
    const sshHosts: string[] = [];
    const stopped = new Set<string>();
    const started = new Set<string>();
    const simulate = (host: string, command: string, input?: string) => {
      const label = command.match(/com\.elanous\.[\w-]+/)?.[0];
      if (label && command.includes('systemctl --user stop')) { stopped.add(label); return { status: 0, stdout: '', stderr: '' }; }
      if (label && command.includes('systemctl --user start')) { started.add(label); return { status: 0, stdout: '', stderr: '' }; }
      if (label && command.includes('systemctl --user is-active')) return { status: (host === 'gcp1' ? !stopped.has(label) : started.has(label)) ? 0 : 1, stdout: '', stderr: '' };
      if (command.includes('systemctl --user') || command.includes('test -f "$HOME/.config/systemd/user/')) return { status: 0, stdout: '', stderr: '' };
      return f.deps.run(host, command, input);
    };
    const run = transferHostRunner('gcp1', (host, command, input) => {
      localCommands.push(command);
      return simulate(host, command, input);
    }, (host, command, input) => {
      sshHosts.push(host);
      if (host === 'gcp1') return { status: 255, stdout: '', stderr: 'Permission denied (publickey)' };
      return simulate(host, command, input);
    });
    const result = transferHq('promote', true, { ...f.deps, home: 'gcp1', standby: 'mshq', run, services: sshServiceController(run) });
    expect(result.ok, JSON.stringify(result.steps)).toBe(true);
    expect(result.steps.find(step => step.step === '⑤b bootout source services')).toMatchObject({ status: 'done' });
    expect(localCommands.some(command => command.includes('systemctl --user stop'))).toBe(true);
    expect(sshHosts).not.toContain('gcp1');
    expect(sshHosts).toContain('mshq');
    expect(JSON.stringify(result)).not.toContain('Permission denied (publickey)');
    expect(result.ok, JSON.stringify(result.steps)).toBe(true);
  } finally { f.cleanup(); }
});

test('one promote and one handback move lease, increase generation and switch cron fence with durable step records', () => {
  const f = drill();
  try {
    const promote = transferHq('promote', true, f.deps);
    expect(promote.ok, JSON.stringify(promote.steps)).toBe(true);
    expect(parseLease(f.store.read().raw)).toMatchObject({ holder: 'MacStudioB1', generation: 8 });
    expect(f.fenceOutputs.slice(0, 4).map(({ host, stdout }) => [host, stdout.trim()])).toEqual([
      ['mbp', 'HQ_FENCE_ALLOWED:7'], ['msb1', ''], ['mbp', ''], ['msb1', 'HQ_FENCE_ALLOWED:8'],
    ]);
    expect(f.fenceOutputs.filter(({ stdout }) => !stdout).every(({ stderr }) => stderr.includes('hq fence: skip'))).toBe(true);
    expect(promote.steps.find(s => s.step === '⑨ final fence')).toMatchObject({ status: 'done', measurement: 'source=skipped target=allowed generation=8' });
    expect(promote.steps.some(s => s.step === '⑧ promotion ⑤ nexus health' && s.status === 'done')).toBe(true);
    const rows = readFileSync(promote.journal!, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(rows.map(row => row.step)).toEqual(promote.steps.map(step => step.step));
    expect(rows.at(-1)).toMatchObject({ step: '⑨ final fence', status: 'done', direction: 'promote' });
    const handback = transferHq('handback', true, f.deps);
    expect(handback.ok, JSON.stringify(handback.steps)).toBe(true);
    expect(parseLease(f.store.read().raw)).toMatchObject({ holder: 'MacBookProM5', generation: 9 });
    expect(f.fenceOutputs.slice(4).map(({ host, stdout }) => [host, stdout.trim()])).toEqual([
      ['msb1', 'HQ_FENCE_ALLOWED:8'], ['mbp', ''], ['msb1', ''], ['mbp', 'HQ_FENCE_ALLOWED:9'],
    ]);
    expect(handback.steps.at(-1)).toMatchObject({ step: '⑨ final fence', measurement: 'source=skipped target=allowed generation=9' });
    expect(readFileSync(handback.journal!, 'utf8')).toContain('"direction":"handback"');
    expect(f.promotions).toBe(1);
    expect(f.confirmations).toBe(2);
    // CEO 12-01: tier 1 returns while nobody holds the lease (standby fenced · home not yet writing).
    expect(f.returnSyncs).toEqual([[handback.from, handback.to, 'released']]);
    expect(handback.steps.map(s => s.step).indexOf('⑥ return sync')).toBe(handback.steps.map(s => s.step).indexOf('⑥ release old lease') + 1);
  } finally { f.cleanup(); }
}, 30_000); // Promote and handback exercise multiple subprocess fences under load.

test('release CAS refuses a new generation acquired by the same host after the transfer precheck', () => {
  const f = drill();
  try {
    const run = f.deps.run;
    let raced = false;
    const result = transferHq('promote', true, { ...f.deps, run: (host, script, input) => {
      if (script.includes('lease release') && !raced) {
        raced = true;
        const local = { config: { hostName: 'MacBookProM5' }, store: f.store,
          hostPath: join(f.dir, 'mbp.host'), localPath: join(f.dir, 'mbp.local'), seenPath: join(f.dir, 'mbp.seen'), log: () => {} };
        expect(hqLease('release', local).ok).toBe(true);
        expect(hqLease('acquire', local).ok).toBe(true);
      }
      return run(host, script, input);
    } });
    expect(raced).toBe(true);
    expect(result.ok).toBe(false);
    expect(result.steps.some(s => s.step === '⑥ release old lease' && s.status === 'failed')).toBe(true);
    expect(parseLease(f.store.read().raw)).toMatchObject({ holder: 'MacBookProM5', generation: 8, renewedAt: 100 });
    expect(f.calls.some(c => c.includes('lease acquire'))).toBe(false);
    expect(f.promotions).toBe(0);
    expect(readFileSync(result.journal!, 'utf8')).toContain('release old lease');
  } finally { f.cleanup(); }
});

test('release CAS retry refuses a newer lease written between remote read and write', () => {
  const f = drill();
  try {
    const cas = f.store.cas.bind(f.store);
    let raced = false;
    f.store.cas = (expected, next) => {
      if (!raced && parseLease(next)?.renewedAt === 0) {
        raced = true;
        const old = parseLease(f.store.read().raw)!;
        expect(cas(expected, serializeLease({ ...old, generation: old.generation + 1 }))).toBe(true);
      }
      return cas(expected, next);
    };
    const result = transferHq('promote', true, f.deps);
    expect(raced).toBe(true);
    expect(result.ok).toBe(false);
    expect(result.steps.some(s => s.step === '⑥ release old lease' && s.status === 'failed')).toBe(true);
    expect(parseLease(f.store.read().raw)).toMatchObject({ holder: 'MacBookProM5', generation: 8, renewedAt: 100 });
    expect(f.calls.some(c => c.includes('lease acquire'))).toBe(false);
  } finally { f.cleanup(); }
});

test('release expectation survives the real remote arbiter CAS script', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hq-remote-release-'));
  try {
    mkdirSync(join(dir, '.elanous-hq'));
    const remote: SshRunner = (_host, script, input) => {
      const r = spawnSync('bash', ['-c', script], { input: input ?? '', encoding: 'utf8', env: { ...process.env, HOME: dir } });
      return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
    };
    const store = sshLeaseStore('arbiter', remote);
    const old = serializeLease({ holder: 'MacBookProM5', generation: 7, acquiredAt: 100, renewedAt: 100, ttlSeconds: 1500 });
    expect(store.cas(null, old)).toBe(true);
    const deps = { config: { hostName: 'MacBookProM5' }, store, hostPath: join(dir, 'host'),
      localPath: join(dir, 'local.json'), seenPath: join(dir, 'seen'), log: () => {} };
    const next = serializeLease({ holder: 'MacBookProM5', generation: 8, acquiredAt: 200, renewedAt: 200, ttlSeconds: 1500 });
    expect(store.cas(old, next)).toBe(true);
    const refused = hqLease('release', deps, { expectedHolder: 'MacBookProM5', expectedGeneration: 7 });
    expect(refused).toMatchObject({ ok: false, action: 'release' });
    expect(store.read().raw).toBe(next);
    const released = hqLease('release', deps, { expectedHolder: 'MacBookProM5', expectedGeneration: 8 });
    expect(released).toMatchObject({ ok: true, record: { holder: 'MacBookProM5', generation: 8, renewedAt: 0 } });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('dry-run and denied confirmation do not release a lease or start promotion', () => {
  const f = drill();
  try {
    const preview = transferHq('promote', false, f.deps);
    expect(preview.ok).toBe(true);
    expect(preview.journal).toBeNull();
    expect(preview.steps.at(-1)?.status).toBe('ready');
    expect(f.confirmations).toBe(0);
    const denied = transferHq('promote', true, { ...f.deps, confirm: () => false });
    expect(denied.ok).toBe(false);
    expect(denied.steps.at(-1)).toMatchObject({ step: '⑤ human confirmation', status: 'failed' });
    expect(parseLease(f.store.read().raw)).toMatchObject({ holder: 'MacBookProM5', generation: 7 });
    expect(f.calls.some(c => /lease (release|acquire)/.test(c))).toBe(false);
    expect(f.promotions).toBe(0);
  } finally { f.cleanup(); }
});

test('unfenced cron and lease race fail closed before release; failed acquisition keeps old host fenced', () => {
  const f = drill();
  try {
    const unfenced = transferHq('promote', true, { ...f.deps, run: (host, script, input) => script.includes('fence-audit')
      ? { status: 0, stdout: `* * * * * elanous hq heartbeat\n---HQ-AUDIT---\n[{"raw":"unfenced"}]\n`, stderr: '' }
      : f.deps.run(host, script, input) });
    expect(unfenced.steps.at(-1)).toMatchObject({ step: '③ cron fence mbp', status: 'failed' });
    const changed = transferHq('promote', true, { ...f.deps, confirm: () => {
      const current = f.store.read();
      f.store.cas(current.raw, serializeLease({ ...parseLease(current.raw)!, generation: 8 }));
      return true;
    } });
    expect(changed.steps.at(-1)).toMatchObject({ step: '⑥ release old lease', status: 'failed' });
    expect(f.calls.some(c => c.includes('lease release'))).toBe(false);
  } finally { f.cleanup(); }
  const g = drill();
  try {
    const failed = transferHq('promote', true, { ...g.deps, run: (host, script, input) => script.includes('lease acquire')
      ? { status: 2, stdout: '', stderr: 'refused' } : g.deps.run(host, script, input) });
    expect(failed.ok).toBe(false);
    expect(failed.steps.at(-1)).toMatchObject({ step: 'halt', status: 'failed' });
    expect(failed.steps.some(s => s.step === '⑨ final fence')).toBe(false);
    expect(g.promotions).toBe(0);
    expect(readFileSync(failed.journal!, 'utf8')).toContain('refused');
  } finally { g.cleanup(); }
});

test('tier 1 return sync carries the release board pointer, gate verdict, trust root and preauth (snapshot -> install)', () => {
  for (const p of ['release/current-board.json', 'release/current-board.jsonl', 'release/gate-verdict.json', 'release/trust-root.json', 'release/preauth']) {
    expect(TIER1_PATHS).toContain(p);
  }
  expect(returnSnapshotScript).toContain('msg/diverted release/current-board.json release/current-board.jsonl release/gate-verdict.json release/trust-root.json release/preauth; do');
  expect(returnInstallScript).toContain('msg/diverted release/current-board.json release/current-board.jsonl release/gate-verdict.json release/trust-root.json release/preauth; do');
  const home = mkdtempSync(join(tmpdir(), 'hq-tier1-release-'));
  try {
    const state = join(home, '.elanous-hqstate');
    mkdirSync(join(state, 'release', 'preauth'), { recursive: true });
    writeFileSync(join(state, 'release', 'current-board.json'), '{"version":"0.4.3"}\n');
    writeFileSync(join(state, 'release', 'preauth', 'a.json'), '{}\n');
    const snap = spawnSync('bash', ['-c', returnSnapshotScript], { encoding: 'utf8', env: { ...process.env, HOME: home, HQ_RETURN_TS: '20261203-060000' } });
    expect(snap.status).toBe(0);
    expect(snap.stdout).toContain('return-snapshot=20261203-060000 dbs=0 paths=2');
    const out = join(home, '.elanous-hqstate-return', '20261203-060000');
    expect(readFileSync(join(out, 'release', 'current-board.json'), 'utf8')).toBe('{"version":"0.4.3"}\n');
    expect(readFileSync(join(out, 'release', 'preauth', 'a.json'), 'utf8')).toBe('{}\n');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('return snapshot refuses a database that disappears before backup', () => {
  const home = mkdtempSync(join(tmpdir(), 'hq-snapshot-missing-'));
  try {
    const source = join(home, '.elanous-hqstate', 'msg', 'messages.db');
    const bin = join(home, 'bin');
    mkdirSync(join(home, '.elanous-hqstate', 'msg'), { recursive: true });
    mkdirSync(bin);
    const python = spawnSync('which', ['python3'], { encoding: 'utf8' });
    expect(python.status).toBe(0);
    const init = spawnSync(python.stdout.trim(), ['-c', 'import sqlite3,sys; sqlite3.connect(sys.argv[1]).execute("create table important (v text)")', source]);
    expect(init.status).toBe(0);
    writeFileSync(join(bin, 'python3'), `#!/bin/sh\nrm -f "$2"\nexec '${python.stdout.trim()}' "$@"\n`);
    chmodSync(join(bin, 'python3'), 0o755);
    const result = spawnSync('bash', ['-c', returnSnapshotScript], { encoding: 'utf8', env: {
      ...process.env, PATH: `${bin}:${process.env.PATH}`, HOME: home, HQ_RETURN_TS: '20261203-060000',
    } });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('backup failed: msg/messages.db');
    expect(result.stdout).not.toContain('return-snapshot=');
    expect(existsSync(source)).toBe(false);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('handback install merges mail written on the home HQ during promotion instead of overwriting it (HQ-MAIL-FENCE)', () => {
  const home = mkdtempSync(join(tmpdir(), 'hq-mail-fence-'));
  try {
    const ddl = 'CREATE TABLE msg_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, sender TEXT NOT NULL, recipient TEXT NOT NULL, body TEXT NOT NULL, kind TEXT, reply_to INTEGER, created_at TEXT NOT NULL, provenance_json TEXT);';
    const sql = (db: string, q: string) => {
      const script = [
        'import sqlite3, sys',
        'path, query = sys.argv[1:]',
        'with sqlite3.connect(path) as connection:',
        '    if query.lstrip().lower().startswith(\'select\'):',
        '        print(connection.execute(query).fetchone()[0] or \'\')',
        '    else:',
        '        connection.executescript(query)',
      ].join('\n');
      const r = spawnSync('python3', ['-c', script, db, q], { encoding: 'utf8' });
      expect(r.status).toBe(0);
      return r.stdout.trim();
    };
    const row = (n: number, who: string) => `INSERT INTO msg_messages(sender,recipient,body,created_at) VALUES('${who}','X','m${n}','2026-12-03T00:00:0${n}Z');`;
    const stage = join(home, '.elanous-hq-return', '20261203-060000');
    const state = join(home, '.elanous');
    mkdirSync(join(stage, 'msg'), { recursive: true });
    mkdirSync(join(state, 'msg'), { recursive: true });
    sql(join(stage, 'msg', 'messages.db'), ddl + row(1, 'A') + row(2, 'B'));      // standby snapshot: m1, m2
    sql(join(state, 'msg', 'messages.db'), ddl + row(1, 'A') + row(3, 'HAND-35') + row(4, 'HAND-35')); // home: m1 + 2 home-only
    const r = spawnSync('bash', ['-c', returnInstallScript], { encoding: 'utf8',
      env: { ...process.env, HOME: home, ELANOUS_STATE_DIR: state, HQ_RETURN_TS: '20261203-060000', HQ_RETURN_SOURCE: `${stage}/` } });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('mail-merged=2');
    expect(sql(join(state, 'msg', 'messages.db'), "SELECT group_concat(body) FROM (SELECT body FROM msg_messages ORDER BY id)")).toBe('m1,m2,m3,m4');
    const retry = spawnSync('bash', ['-c', returnInstallScript], { encoding: 'utf8',
      env: { ...process.env, HOME: home, ELANOUS_STATE_DIR: state, HQ_RETURN_TS: '20261203-060000', HQ_RETURN_SOURCE: `${stage}/` } });
    expect(retry.status).toBe(0);
    expect(retry.stdout).toContain('mail-merged=0');
    expect(sql(join(state, 'msg', 'messages.db'), "SELECT group_concat(body) FROM (SELECT body FROM msg_messages ORDER BY id)")).toBe('m1,m2,m3,m4');
    writeFileSync(join(stage, 'msg', 'messages.db'), 'not a database');
    const broken = spawnSync('bash', ['-c', returnInstallScript], { encoding: 'utf8',
      env: { ...process.env, HOME: home, ELANOUS_STATE_DIR: state, HQ_RETURN_TS: '20261203-060000', HQ_RETURN_SOURCE: `${stage}/` } });
    expect(broken.status).not.toBe(0);
    expect(broken.stderr).toContain('quick_check failed: msg/messages.db');
    expect(sql(join(state, 'msg', 'messages.db'), "SELECT group_concat(body) FROM (SELECT body FROM msg_messages ORDER BY id)")).toBe('m1,m2,m3,m4');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('handback refuses a failed mail merge even when its output looks numeric', () => {
  const home = mkdtempSync(join(tmpdir(), 'hq-mail-merge-failure-'));
  try {
    const stage = join(home, '.elanous-hq-return', '20261203-060000');
    const state = join(home, '.elanous');
    const bin = join(home, 'bin');
    mkdirSync(join(stage, 'msg'), { recursive: true });
    mkdirSync(join(state, 'msg'), { recursive: true });
    mkdirSync(bin);
    const python = spawnSync('which', ['python3'], { encoding: 'utf8' });
    expect(python.status).toBe(0);
    const ddl = 'CREATE TABLE msg_messages (id INTEGER PRIMARY KEY, sender TEXT, recipient TEXT, body TEXT, kind TEXT, reply_to INTEGER, created_at TEXT, provenance_json TEXT)';
    for (const db of [join(stage, 'msg', 'messages.db'), join(state, 'msg', 'messages.db')]) {
      const setup = spawnSync(python.stdout.trim(), ['-c', 'import sqlite3,sys; db=sqlite3.connect(sys.argv[1]); db.execute(sys.argv[2]); db.commit()', db, ddl]);
      expect(setup.status).toBe(0);
    }
    writeFileSync(join(bin, 'python3'), `#!/bin/sh\nif [ "$#" -eq 3 ] && [ "$1" = - ] && [ "$3" = '${join(state, 'msg', 'messages.db')}' ]; then echo 0; exit 1; fi\nexec '${python.stdout.trim()}' "$@"\n`);
    chmodSync(join(bin, 'python3'), 0o755);
    const result = spawnSync('bash', ['-c', returnInstallScript], { encoding: 'utf8', env: {
      ...process.env, PATH: `${bin}:${process.env.PATH}`, HOME: home, ELANOUS_STATE_DIR: state,
      HQ_RETURN_TS: '20261203-060000', HQ_RETURN_SOURCE: `${stage}/`,
    } });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('mail merge failed');
    expect(result.stdout).not.toContain('return-sync=');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('planned promotion with missing standby units refuses before stopping the source or moving the lease', () => {
  const f = drill([['host-a', 'host-a'], ['host-b', 'host-b']]);
  try {
    const stopped = new Set<string>();
    const result = transferHq('promote', true, {
      ...f.deps,
      services: {
        plistExists: () => false,
        isLoaded: (host, label) => host === 'host-a' && !stopped.has(label),
        bootout: (_host, label) => { stopped.add(label); return { ok: true, detail: 'stopped' }; },
        retireLegacyTelegram: () => ({ ok: true, detail: 'inactive' }),
        bootstrap: () => { throw new Error('must not start standby'); },
      },
      ensureStandbyPlists: () => ({ ok: false, measurement: 'read-only filesystem' }),
    });
    expect(result.ok).toBe(false);
    expect(f.calls.filter(call => /hq lease (release|acquire)/.test(call))).toEqual([]);
    expect(stopped.size).toBe(0);
    expect(result.steps.at(-1)).toMatchObject({ step: '⑧a standby service plists', status: 'failed' });
  } finally { f.cleanup(); }
});
