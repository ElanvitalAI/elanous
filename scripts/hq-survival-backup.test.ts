import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHqConfigVaultFixture, missingVaultTools, vaultTestSkipReason } from './hq-config-vault.test-fixture.js';
import { runSimWorldPackInProcess } from '../src/ux-sim/sim-world/kernel.js';

import { mirrorTurnsWanted, runMirrorTurns } from '../src/ux-sim/sim-world/ops/mirror-keeps-its-base.js';
import { runMirrorProducer } from '../src/ux-sim/sim-world/ops/promote-mirror-symlink.js';

const REPO = resolve(import.meta.dir, '..');
const SCRIPT = join(REPO, 'scripts', 'hq-survival-backup.sh');
const PACK_ROOT = join(REPO, 'src', 'ux-sim', 'worlds');
const EXPECT_FILE = join(PACK_ROOT, 'expect', 'survival-backup', 'fingerprint-runtime.json');
const cleanupDirs: string[] = [];

function scratch(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanupDirs.push(dir);
  return dir;
}

// Host diagnostics are outside these backup fixtures; never contact the host's eln.
function withoutHostEln(root: string): string {
  const bin = join(root, 'fixture-bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'eln'), '#!/bin/sh\nexit 127\n', { mode: 0o755 });
  return `${bin}:${process.env.PATH}`;
}

afterEach(() => {
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

test('direct t2 execution has no merge markers and completes the backup copy', () => {
  const scriptCode = readFileSync(SCRIPT, 'utf8');
  expect(scriptCode).not.toMatch(/^<<<<<<<|^=======|^>>>>>>>/mu);

  const root = scratch('backup-direct-t2-');
  const work = join(root, 'work');
  const src = join(root, 'source');
  const graph = join(root, 'graph.json');
  mkdirSync(src, { recursive: true });
  writeFileSync(join(src, 'data'), 'fixture data\n');
  writeFileSync(graph, JSON.stringify([{ host: 'fixture', path: 'data', tags: ['backup', 't2', 'path'] }]));

  const result = spawnSync(SCRIPT, ['t2'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: withoutHostEln(root),
      HOME: root,
      HQ_BACKUP_SRC: src,
      HQ_BACKUP_HQ: join(root, 'hq'),
      HQ_BACKUP_GRAPH_FILE: graph,
      HQ_BACKUP_LOCAL_MODE: '1',
      HQ_BACKUP_WORK: work,
      HQ_BACKUP_STANDBY_ROOT: join(root, 'standby'),
    },
  });
  expect(result.status, result.stderr).toBe(0);
  expect(readFileSync(join(root, 'standby', 't2', 'latest', 'elanous', 'data'), 'utf8')).toBe('fixture data\n');
  expect(readFileSync(join(work, 'LEDGER.tsv'), 'utf8')).toContain('\tt2\tOK\t');
});

test('t2 removes only stale work copies after locking', () => {
  const root = scratch('backup-stale-');
  const work = join(root, 'work');
  const src = join(root, 'source');
  const graph = join(root, 'graph.json');
  const outside = join(root, 'outside');
  for (const path of [src, outside, join(work, 't1-old'), join(work, 't1-young'), join(work, 'unrelated')]) mkdirSync(path, { recursive: true });
  writeFileSync(join(outside, 'keep'), 'safe');
  symlinkSync(outside, join(work, 't2-link'));
  const old = new Date(Date.now() - 7 * 3600_000);
  utimesSync(join(work, 't1-old'), old, old);
  utimesSync(join(work, 'unrelated'), old, old);
  writeFileSync(graph, JSON.stringify([{ host: 'fixture', path: 'data', tags: ['backup', 't2', 'path'] }]));
  writeFileSync(join(src, 'data'), 'fixture');
  // 출처: #51573 fixture uses 60 seconds for seven real backups; this single-run test uses a 30-second timeout budget.
  const result = spawnSync('bash', [SCRIPT, 't2'], { encoding: 'utf8', timeout: 30000, env: { ...process.env, PATH: withoutHostEln(root), HOME: root, HQ_BACKUP_SRC: src, HQ_BACKUP_HQ: join(root, 'hq'), HQ_BACKUP_GRAPH_FILE: graph, HQ_BACKUP_LOCAL_MODE: '1', HQ_BACKUP_WORK: work, HQ_BACKUP_STANDBY_ROOT: join(root, 'standby') } });
  expect(existsSync(join(work, 't1-old')), result.stderr).toBe(false);
  expect(result.status, result.stderr).toBe(0);
  expect(readFileSync(join(work, 'LEDGER.tsv'), 'utf8')).toContain('removed=1');
  expect(existsSync(join(work, 't1-young'))).toBe(true);
  expect(existsSync(join(work, 'unrelated'))).toBe(true);
  expect(existsSync(join(work, 't2-link'))).toBe(true);
  expect(readFileSync(join(outside, 'keep'), 'utf8')).toBe('safe');
});

test('interrupted t2 removes its own work copy and releases its lock', async () => {
  const root = scratch('backup-interrupted-');
  const src = join(root, 'source'), work = join(root, 'work'), bin = join(root, 'bin');
  mkdirSync(src); mkdirSync(bin);
  const graph = join(root, 'graph.json'), marker = join(root, 'started');
  writeFileSync(join(src, 'data'), 'fixture');
  writeFileSync(graph, JSON.stringify([{ host: 'fixture', path: 'data', tags: ['backup', 't2', 'path'] }]));
  writeFileSync(join(bin, 'rsync'), '#!/bin/sh\ntouch "$HOME/started"\nsleep 2\nexit 0\n');
  chmodSync(join(bin, 'rsync'), 0o755);
  const child = spawn('bash', [SCRIPT, 't2'], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, HOME: root, HQ_BACKUP_TAG: 'interrupted', HQ_BACKUP_SRC: src, HQ_BACKUP_HQ: join(root, 'hq'), HQ_BACKUP_GRAPH_FILE: graph, HQ_BACKUP_LOCAL_MODE: '1', HQ_BACKUP_WORK: work, HQ_BACKUP_STANDBY_ROOT: join(root, 'standby') }, stdio: 'ignore' });
  const ended = new Promise<number | null>(resolve => child.on('close', resolve));
  try {
    for (let i = 0; i < 100 && !existsSync(marker) && child.exitCode === null; i++) await Bun.sleep(50);
    expect(existsSync(marker)).toBe(true);
    expect(existsSync(join(work, 't2-interrupted'))).toBe(true);
    child.kill('SIGTERM');
    const code = await Promise.race([ended, Bun.sleep(10000).then(() => null)]);
    expect(code).not.toBe(0);
    expect(code).not.toBe(null);
    expect(existsSync(join(work, 't2-interrupted'))).toBe(false);
    expect(existsSync(join(work, 'state/copy-t2.lock'))).toBe(false);
  } finally { if (child.exitCode === null) child.kill('SIGKILL'); }
}, 15000);

test('t1 reports a skipped vault bundle when age is missing and mirrors redacted config', () => {
  const root = scratch('mirror-no-age-');
  const bin = join(root, 'bin');
  const src = join(root, 'state');
  const graph = join(root, 'graph.json');
  const mirror = join(root, 'mirror');
  const standby = join(root, 'standby');
  mkdirSync(bin);
  mkdirSync(src);
  for (const tool of ['bash', 'bun', 'python3', 'dirname', 'date', 'mkdir', 'find', 'sort', 'xargs', 'shasum', 'sha1sum', 'cut', 'cat', 'rsync', 'ln', 'cp', 'mv', 'rm']) {
    const executable = Bun.which(tool);
    if (executable) symlinkSync(executable, join(bin, tool));
  }
  writeFileSync(graph, JSON.stringify([{ host: 'host-a', path: 'config.json', tags: ['backup', 't1', 'path'] }]));
  writeFileSync(join(src, 'config.json'), JSON.stringify({ telegram: { enabled: true, botToken: 'fixture-token' } }));
  const run = spawnSync(Bun.which('bash')!, [SCRIPT, 't1'], { encoding: 'utf8', env: {
    ...process.env,
    HOME: root,
    PATH: bin,
    HQ_BACKUP_SRC: src,
    HQ_BACKUP_GRAPH_FILE: graph,
    HQ_BACKUP_LOCAL_MODE: '1',
    HQ_BACKUP_WORK: join(root, 'work'),
    HQ_BACKUP_STANDBY_ROOT: standby,
    HQ_BACKUP_MIRROR: mirror,
  } });
  expect(run.status, run.stderr).toBe(0);
  expect(run.stdout).toContain('vault bundle skipped: age missing');
  expect(JSON.parse(readFileSync(join(mirror, 'config.redacted.json'), 'utf8'))).toEqual({
    telegram: { enabled: true, botToken: '<redacted>' },
  });
  expect(existsSync(join(standby, 't1/latest/config-secrets.json.age'))).toBe(false);
});

test.skipIf(Boolean(missingVaultTools))('t1 mirrors sanitized config and keeps Telegram routing and vault references' + vaultTestSkipReason, () => {
  const root = scratch('mirror-config-');
  const src = join(root, 'state');
  const mirror = join(root, 'mirror');
  const graph = join(root, 'graph.json');
  mkdirSync(src);
  writeFileSync(graph, JSON.stringify([{ host: 'host-a', path: 'config.json', tags: ['backup', 't1', 'path'] }]));
  const vault = createHqConfigVaultFixture(root, src);
  const fixtureSecret = 'fixture-inline-secret';
  const tabs = { 'telegram:1': { tokenRef: 'ref:secret:telegram:fixture' } };
  writeFileSync(join(src, 'config.json'), JSON.stringify({
    telegram: { enabled: true, channels: [{ name: 'ops', chatId: 42, botToken: fixtureSecret }] },
    tabs,
    workspaceKey: 'route-key',
    repoPath: join(root, 'repo'),
    llm: { apiKey: fixtureSecret },
    password: fixtureSecret,
  }));

  const fixturePath = withoutHostEln(root);
  const backup = () => vault.backup({
    ...process.env,
    PATH: fixturePath,
    HOME: root,
    HQ_BACKUP_SRC: src,
    HQ_BACKUP_GRAPH_FILE: graph,
    HQ_BACKUP_LOCAL_MODE: '1',
    HQ_BACKUP_WORK: join(root, 'work'),
    HQ_BACKUP_STANDBY_ROOT: join(root, 'standby'),
    HQ_BACKUP_MIRROR: mirror,
  });

  const run = backup();
  expect(run.status, run.stderr).toBe(0);
  expect(existsSync(join(mirror, 'config.redacted.json'))).toBe(true);
  expect(existsSync(join(mirror, 'config.json'))).toBe(false);
  const vaultArchive = join(root, 'standby/t1/latest/config-secrets.json.age');
  expect(existsSync(vaultArchive)).toBe(true);
  expect(existsSync(join(mirror, 'config-secrets.json.age'))).toBe(false);
  expect(readFileSync(vaultArchive).includes(fixtureSecret)).toBe(false);
  const redacted = readFileSync(join(mirror, 'config.redacted.json'), 'utf8');
  expect(redacted.includes(fixtureSecret)).toBe(false);
  expect(JSON.parse(redacted)).toEqual({
    telegram: { enabled: true, channels: [{ name: 'ops', chatId: 42, botToken: '<redacted>' }] },
    tabs,
    workspaceKey: 'route-key',
    repoPath: join(root, 'repo'),
    llm: { apiKey: '<redacted>' },
    password: '<redacted>',
  });

  expect(JSON.parse(readFileSync(join(mirror, 'config.redacted.json.home'), 'utf8'))).toBe(root);

  const firstCiphertext = readFileSync(vaultArchive);
  const changed = readFileSync(join(src, 'config.json'), 'utf8').replaceAll(fixtureSecret, 'rotated-fixture-secret');
  writeFileSync(join(src, 'config.json'), changed);
  const rotation = backup();
  expect(rotation.status, rotation.stderr).toBe(0);
  expect(rotation.stdout).toContain('mirror=applied');
  expect(readFileSync(vaultArchive).equals(firstCiphertext)).toBe(false);
  expect(readFileSync(join(mirror, 'config.redacted.json'), 'utf8')).toBe(redacted);

  writeFileSync(join(src, 'config.json'), '{}');
  const update = backup();
  expect(update.status, update.stderr).toBe(0);
  expect(update.stdout).toContain('mirror=applied');
  expect(JSON.parse(readFileSync(join(mirror, 'config.redacted.json'), 'utf8'))).toEqual({});
  expect(existsSync(vaultArchive)).toBe(false);
});

test('t1 generations link unchanged databases but preserve WAL-only updates', () => {
  const root = scratch('mirror-incremental-');
  const src = join(root, 'src'), standby = join(root, 'standby'), graph = join(root, 'graph.json');
  mkdirSync(src);
  mkdirSync(join(standby, 't2/base/elanous'), { recursive: true });
  symlinkSync('base', join(standby, 't2/latest'));
  const db = new Database(join(src, 'state.db'));
  db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE records (v TEXT); INSERT INTO records VALUES (\'first\')');
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  writeFileSync(join(src, 'changed.txt'), 'one');
  writeFileSync(graph, JSON.stringify([
    { host: 'fixture', path: 'state.db', tags: ['backup', 't1', 'sqlite'] },
    { host: 'fixture', path: 'changed.txt', tags: ['backup', 't1', 'path'] },
  ]));
  const fixturePath = withoutHostEln(root);
  const run = (force = false) => {
    const r = spawnSync('bash', [SCRIPT, 't1'], { encoding: 'utf8', env: { ...process.env, PATH: fixturePath, HOME: root,
      HQ_BACKUP_SRC: src, HQ_BACKUP_HQ: join(root, 'hq'), HQ_BACKUP_GRAPH_FILE: graph,
      HQ_BACKUP_LOCAL_MODE: '1', HQ_BACKUP_WORK: join(root, 'work'), HQ_BACKUP_STANDBY_ROOT: standby,
      HQ_FORCE_APPLY_MIRROR: force ? '1' : '0', HQ_BACKUP_MIRROR: join(root, 'mirror') } });
    expect(r.status, r.stderr).toBe(0);
    return readFileSync(join(standby, 't1/latest/elanous/state.db'));
  };
  try {
    const first = run();
    writeFileSync(join(src, 'changed.txt'), 'changed');
    const second = run();
    expect(second.equals(first)).toBe(true);
    const generations = readdirSync(join(standby, 't1')).filter(n => n !== 'latest').sort();
    expect(generations).toHaveLength(2);
    expect(statSync(join(standby, 't1', generations[0]!, 'elanous/state.db')).ino)
      .toBe(statSync(join(standby, 't1', generations[1]!, 'elanous/state.db')).ino);
    const sourceStat = statSync(join(src, 'state.db'));
    db.exec("INSERT INTO records VALUES ('second')");
    expect(statSync(join(src, 'state.db')).mtimeMs).toBe(sourceStat.mtimeMs);
    expect(statSync(join(src, 'state.db')).size).toBe(sourceStat.size);
    const third = run();
    expect(third.length).toBe(first.length);
    for (const path of [join(standby, 't1/latest/elanous/state.db'), join(root, 'mirror/state.db')]) {
      const restored = new Database(path, { readonly: true });
      try { expect(restored.query('SELECT v FROM records ORDER BY rowid').values()).toEqual([['first'], ['second']]); }
      finally { restored.close(); }
    }
    // Force one more application so the other alternating working copy is refreshed too.
    run(true);
    for (const path of [join(root, 'mirror/state.db'), join(root, 'mirror.incoming/state.db')]) {
      const restored = new Database(path, { readonly: true });
      try { expect(restored.query('SELECT v FROM records ORDER BY rowid').values()).toEqual([['first'], ['second']]); }
      finally { restored.close(); }
    }
    expect(readFileSync(join(standby, 't1', generations[0]!, 'elanous/state.db')).equals(first)).toBe(true);
  } finally { db.close(); }
});

test('the production mirror excludes source and legacy-tier symlinks', () => {
  const result = runMirrorProducer(scratch('mirror-producer-'));
  expect(result.status, result.output).toBe(0);
  expect(result.links).toEqual([]);
  expect(result.regular).toBe(true);
  expect(result.core).toBe(true);
});

describe('SURVIVAL-BACKUP-CRITPATH-PRUNE-3 fingerprint runtime and excluded targets', () => {
  test('single fingerprint completes under 30s and recorded targets omit explicit and nested critpath-prepared paths', () => {
    const root = scratch('fp-runtime-');
    const src = join(root, 'src');
    const hq = join(root, 'hq');
    const work = join(root, 'work');
    mkdirSync(join(src, 'release', '0.4.x', 'critpath-prepared'), { recursive: true });
    mkdirSync(join(src, 'decisions', 'critpath-prepared'), { recursive: true });
    mkdirSync(join(src, 'decisions', 'critpath-prepared-copy'), { recursive: true });
    mkdirSync(hq, { recursive: true });

    const db = new Database(join(src, 'release', 'features.sqlite'));
    db.exec('CREATE TABLE features (id TEXT PRIMARY KEY); INSERT INTO features VALUES ("PRUNE-3");');
    db.close();
    writeFileSync(join(src, 'decisions', 'policy.json'), '{"ok":true}\n');
    writeFileSync(join(src, 'decisions', 'critpath-prepared-copy', 'keep.json'), '{"keep":true}\n');
    writeFileSync(join(src, 'decisions', 'critpath-prepared', 'nested-heavy.bin'), 'excluded\n');
    writeFileSync(join(src, 'release', '0.4.x', 'critpath-prepared', 'blob.bin'), 'excluded\n');

    const graphFile = join(root, 'guardian-backup-graph.json');
    writeFileSync(
      graphFile,
      JSON.stringify([
        { host: 'graph-host-7', path: 'release/features.sqlite', tags: ['backup', 't1', 'sqlite'] },
        { host: 'graph-host-7', path: 'decisions', tags: ['backup', 't1', 'path'] },
        { host: 'graph-host-7', path: 'release/0.4.x/critpath-prepared', tags: ['backup', 't1', 'path'] },
      ]),
    );

    const targetsFile = join(work, 'fingerprint-targets.txt');
    const ledgerFile = join(work, 'LEDGER.tsv');
    const env: NodeJS.ProcessEnv = {
      NODE_ENV: 'test',
      PATH: process.env.PATH,
      HOME: root,
      HQ_BACKUP_SRC: src,
      HQ_BACKUP_HQ: hq,
      HQ_BACKUP_GRAPH_FILE: graphFile,
      HQ_BACKUP_LOCAL_MODE: '1',
      HQ_BACKUP_WORK: work,
      HQ_BACKUP_LEDGER: ledgerFile,
      HQ_BACKUP_FINGERPRINT_TARGETS: targetsFile,
      HQ_BACKUP_STANDBY_ROOT: join(root, 'standby'),
      HQ_BACKUP_MIRROR: join(root, 'mirror'),
    };

    const startedMs = performance.now();
    const fpRun = spawnSync('bash', [SCRIPT, 'fingerprint'], { cwd: root, env, encoding: 'utf8' });
    const elapsedMs = performance.now() - startedMs;

    expect(fpRun.status, fpRun.stderr).toBe(0);
    // 출처: #44273 SURVIVAL-BACKUP-CRITPATH-PRUNE-3 doneCriterion (30s fingerprint bound)
    expect(elapsedMs).toBeLessThan(30_000);
    expect(fpRun.stdout).toContain('peer=graph-host-7');
    expect(fpRun.stdout).toContain('files=3');

    const recordedTargets = readFileSync(targetsFile, 'utf8').split('\n').filter(Boolean);
    expect(recordedTargets).toEqual([
      'decisions/critpath-prepared-copy/keep.json',
      'decisions/policy.json',
      'release/features.sqlite',
    ]);
    expect(recordedTargets.some((line) => /(?:^|\/)critpath-prepared(?:\/|$)/u.test(line))).toBe(false);

    const ledgerLines = readFileSync(ledgerFile, 'utf8').split('\n').filter(Boolean);
    expect(ledgerLines.some((line) => line.includes('\tfingerprint\tOK\t'))).toBe(true);
  });

  for (const seed of [1, 2, 3, 4, 5]) { // 출처: SimWorld 5-seed both-engine conformance
    test(`sim scene survival-backup/FINGERPRINT-RUNTIME seed ${seed} passes on both engines`, async () => {
      const runDir = scratch(`sim-fp-runtime-s${seed}-`);
      const out = await runSimWorldPackInProcess({
        world: 'survival-backup',
        packRoot: PACK_ROOT,
        only: 'FINGERPRINT-RUNTIME',
        seed,
        engine: 'both',
        expectFile: EXPECT_FILE,
        expectBaseFile: null,
        runDir,
      });
      for (const row of out.rows) if (row.actual !== 'pass') throw new Error(JSON.stringify(row));
      expect(out.rows.map((r) => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual([
        'legacy:pass:pass',
        'graph:pass:pass',
      ]);
    });
  }
});

test('full backup keeps the last good mirror when the unchanged t1 must reapply a corrupt t2 snapshot', () => {
  const root = scratch('mirror-reapply-');
  const src = join(root, 'src');
  const standby = join(root, 'standby');
  const mirror = join(root, 'mirror');
  const work = join(root, 'work');
  const graphFile = join(root, 'graph.json');
  mkdirSync(src);
  for (const file of ['critical.sqlite', 'registry.sqlite']) {
    const db = new Database(join(src, file));
    db.exec('CREATE TABLE evidence (id INTEGER); INSERT INTO evidence VALUES (12);');
    db.close();
  }
  writeFileSync(graphFile, JSON.stringify([
    { host: 'test-standby', path: 'critical.sqlite', tags: ['backup', 't1', 'sqlite'] },
    { host: 'test-standby', path: 'registry.sqlite', tags: ['backup', 't2', 'sqlite'] },
  ]));
  const run = (command: string, tag: string, force = '0') => spawnSync('bash', [SCRIPT, command], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      HOME: root,
      HQ_BACKUP_SRC: src,
      HQ_BACKUP_GRAPH_FILE: graphFile,
      HQ_BACKUP_LOCAL_MODE: '1',
      HQ_BACKUP_STANDBY_ROOT: standby,
      HQ_BACKUP_MIRROR: mirror,
      HQ_BACKUP_WORK: work,
      HQ_BACKUP_TAG: tag,
      HQ_FORCE_APPLY_MIRROR: force,
    },
  });

  const full = run('full', 'first');
  expect(full.status, full.stderr).toBe(0);
  expect(full.stdout).toContain('mirror=applied dbs=2/2');
  const marker = readFileSync(join(mirror, '.mirror-applied'), 'utf8');
  expect(marker.trimEnd().endsWith(' first')).toBe(true);

  writeFileSync(join(standby, 't2', 'latest', 'elanous', 'invalid registry.sqlite'), 'corrupt');
  const retry = run('t1', 'retry', '1');
  expect(retry.status).toBe(1);
  expect(retry.stdout).toContain('t1 FAIL · mirror=REFUSED dbs=');   // main's refusal form, read by standby-readiness
  expect(readFileSync(join(work, 'LEDGER.tsv'), 'utf8')).toContain('retry\tt1\tt1\tFAIL\t');
  expect(readFileSync(join(mirror, '.mirror-applied'), 'utf8')).toBe(marker);
});

test('t1, t2, and daily events execute graph tiers and propagate t2 failure before t1', () => {
  const root = scratch('backup-events-');
  const src = join(root, 'src');
  const standby = join(root, 'standby');
  const mirror = join(root, 'mirror');
  const work = join(root, 'work');
  const graphFile = join(root, 'graph.json');
  mkdirSync(src);
  for (const file of ['critical.sqlite', 'registry.sqlite']) {
    const db = new Database(join(src, file));
    db.exec('CREATE TABLE evidence (id INTEGER); INSERT INTO evidence VALUES (1);');
    db.close();
  }
  writeFileSync(graphFile, JSON.stringify([
    { host: 'test-standby', path: 'critical.sqlite', tags: ['backup', 't1', 'sqlite'] },
    { host: 'test-standby', path: 'registry.sqlite', tags: ['backup', 't2', 'sqlite'] },
  ]));
  const run = (command: string, event: string, tag: string) => spawnSync(
    'bash', [SCRIPT, command, '--event', event], {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        HOME: root,
        HQ_BACKUP_SRC: src,
        HQ_BACKUP_GRAPH_FILE: graphFile,
        HQ_BACKUP_LOCAL_MODE: '1',
        HQ_BACKUP_STANDBY_ROOT: standby,
        HQ_BACKUP_MIRROR: mirror,
        HQ_BACKUP_WORK: work,
        HQ_BACKUP_TAG: tag,
      },
    },
  );

  expect(run('t1', 't1', 'event-t1').status).toBe(0);
  expect(run('t2', 't2', 'event-t2').status).toBe(0);
  const daily = run('daily', 'daily', 'event-daily');
  expect(daily.status, daily.stderr).toBe(0);
  const ledger = readFileSync(join(work, 'LEDGER.tsv'), 'utf8').split('\n');
  const dailyT2 = ledger.findIndex((line) => line.includes('\tdaily\tt2\tOK\t') && line.includes('event=daily'));
  const dailyT1 = ledger.findIndex((line) => line.includes('\tdaily\tt1\t') && line.includes('event=daily'));
  expect(dailyT2).toBeGreaterThan(0);
  expect(dailyT1).toBeGreaterThan(dailyT2);
  expect(ledger.some((line) => line.includes('\tt1\tOK\t') && line.includes('event=t1'))).toBe(true);
  expect(ledger.some((line) => line.includes('\tt2\tOK\t') && line.includes('event=t2'))).toBe(true);

  writeFileSync(join(src, 'registry.sqlite'), 'corrupt sqlite');
  const failedDaily = run('daily', 'daily-fail', 'event-daily-fail');
  expect(failedDaily.status).toBe(1);
  const failedLedger = readFileSync(join(work, 'LEDGER.tsv'), 'utf8');
  expect(failedLedger).toContain('\tdaily\tt2\tFAIL\t');
  const failedEventRows = failedLedger.split('\n').filter((line) => line.includes('event=daily-fail'));
  expect(failedEventRows).toHaveLength(1);
  expect(failedEventRows[0]).toContain('\tdaily\tt2\tFAIL\t');
});

test('the mirror copies its t2 base once per t2 generation, shares no file with it, and a damaged working copy never replaces the last good mirror', () => {
  expect(runMirrorTurns(scratch('mirror-base-'))).toEqual(mirrorTurnsWanted);
}, 60_000); // 출처: #51573 seven real backup runs on a loaded host
