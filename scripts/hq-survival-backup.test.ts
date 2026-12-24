import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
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

afterEach(() => {
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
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
  const result = spawnSync('bash', [SCRIPT, 't2'], { encoding: 'utf8', timeout: 30000, env: { ...process.env, HOME: root, HQ_BACKUP_SRC: src, HQ_BACKUP_HQ: join(root, 'hq'), HQ_BACKUP_GRAPH_FILE: graph, HQ_BACKUP_LOCAL_MODE: '1', HQ_BACKUP_WORK: work, HQ_BACKUP_STANDBY_ROOT: join(root, 'standby') } });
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

  const backup = () => vault.backup({
    ...process.env,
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

test('the mirror copies its t2 base once per t2 generation, shares no file with it, and a damaged working copy never replaces the last good mirror', () => {
  expect(runMirrorTurns(scratch('mirror-base-'))).toEqual(mirrorTurnsWanted);
}, 60_000); // 출처: #51573 seven real backup runs on a loaded host
