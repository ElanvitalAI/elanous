import { exerciseRemoteBackup } from '../ux-sim/sim-world/ops/remote-backup.fixture.js';
import { Command } from 'commander';
import { registerFederationCommands } from '../cli/federation-cli.js';
import { testSystemUnitRetirement } from './legacy-telegram-retirement.fixture.js';
// E4 sim · HQ-MOVE-TOOLING-FIXES (0.4.3 P0):
//   1. fence-audit recognizes --config-dir / --state-dir / --state-root / inline VAR=val / env-prefixed
//      `loop trigger tick` and `hq heartbeat` lines → hqFenceAudit() === [] & cronFenceVerdict.ok === true,
//      while still catching unfenced writers with the same prefixes.
//   2. transferHq('promote', false, ...) dry-run checks ①~⑤ reach done/ready with real hqFenceAudit output.
//   3. scripts/hq-survival-backup.sh full runs t2 BEFORE t1 + apply_mirror (even when t1 hash is unchanged),
//      bringing mirror graph-trigger-registry.db row count (49 stale -> 122 rows, 117 live) to exact parity with HQ.
//   4. Standby trigger tools sync copies all 25/28 missing safe tools into mirror/standby while excluding
//      hq-survival-backup.sh, rail-*, cloud-golden-image*, image-bake*, and secrets (0 forbidden copied).
//   5. Runbook 내부 문서 `HQ-STANDBY-SWITCH` A3 & §7 match CLI `federation up --host` support.
import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { cronFenceVerdict, hqFenceAudit } from './fence-audit.js';
import { fileLeaseStore, serializeLease, type SshRunner } from './lease.js';
import {
  extractSeatStateToolRefs,
  isForbiddenStandbyToolPath,
  planStandbyTriggerToolsSync,
  planSurvivalFullOrder,
  syncStandbyTriggerTools,
  verifyMirrorTriggerParity,
} from './survival-mirror.js';
import { transferHq } from './transfer.js';

const REPO = resolve(import.meta.dir, '../..');
const roots: string[] = [];

function scratch(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

function createTriggerRegistryDb(dbPath: string, totalRows: number, liveRows: number): void {
  mkdirSync(join(dbPath, '..'), { recursive: true });
  const db = new Database(dbPath);
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS graph_triggers (id TEXT PRIMARY KEY, mode TEXT NOT NULL, scope TEXT NOT NULL)`);
    db.exec(`DELETE FROM graph_triggers`);
    const ins = db.query(`INSERT INTO graph_triggers (id, mode, scope) VALUES (?, ?, ?)`);
    for (let i = 0; i < totalRows; i++) {
      const mode = i < liveRows ? 'live' : 'off';
      const scope = i < 4 ? 'host' : 'hq';
      ins.run(`trig-${i + 1}`, mode, scope);
    }
  } finally {
    db.close();
  }
}

describe('HQ-MOVE-TOOLING-FIXES — fence-audit, survival full order, standby tools sync, and runbook', () => {
  test.each(['default', 'absolute'] as const)('remote full promote resolves %s standby paths', (mode) => {
    const result = exerciseRemoteBackup(scratch('hq-remote-home-'), mode);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('mirror=applied');
    expect(result.mirror).toBe('version: 1\n');
    expect(result.tier).toBe('version: 1\n');
    expect(result.marker).toBe(true);
    expect(result.tool).toBe('remote tool\n');
    expect(result.wrongHome).toBe(false);
  });

  test('same-content remote full promote reports failure when the standby mirror cannot be recreated', () => {
    const result = exerciseRemoteBackup(scratch('hq-remote-home-'), 'blocked');
    expect(result.firstStatus, result.stderr).toBe(0);
    expect(result.status).toBe(1);
    expect(result.stdout).not.toContain('mirror=applied');
    expect(result.stdout).not.toContain('SAME-CONTENT-APPLIED');
    expect(result.lastT1Result).toBe('FAIL');
    expect(result.marker).toBe(false);
    expect(result.tier).toBe('version: 1\n');
  });

  test('1. fence-audit recognizes --config-dir and inline/env-prefixed tick & heartbeat lines while still catching unfenced writers', () => {
    const cleanCrontab = [
      '*/5 * * * * ELANOUS_STATE_DIR=~/.elanous-hqstate eln --config-dir ~/.elanous-hqstate hq heartbeat',
      '* * * * * ELANOUS_STATE_DIR=~/.elanous-hqstate bun bin/elanous.mjs --config-dir ~/.elanous-hqstate loop trigger tick --state-root ~/.elanous-hqstate --if-stale 100',
      '* * * * * env ELANOUS_STATE_DIR=~/.elanous-hqstate ELANOUS_CONFIG_DIR=~/.elanous-hqstate bun bin/elanous.mjs --config-dir=~/.elanous-hqstate loop trigger tick --if-stale 100',
      '* * * * * ELANOUS_STATE_DIR=~/.elanous-hqstate eln --state-dir ~/.elanous-hqstate --config-dir ~/.elanous-hqstate loop trigger tick',
      '*/10 * * * * ELANOUS_STATE_DIR=~/.elanous-hqstate eln --config-dir ~/.elanous-hqstate hq fence --role cron -- bun scripts/steward.ts',
    ].join('\n') + '\n';

    const audit = hqFenceAudit({ read: () => cleanCrontab, loops: () => [], log: (() => undefined) as never });
    expect(audit).toEqual([]);
    const verdict = cronFenceVerdict(cleanCrontab, audit);
    expect(verdict.ok).toBe(true);
    expect(verdict.unfenced).toBe(0);
    expect(verdict.heartbeat).toBe(true);
    expect(verdict.triggerTick).toBe(true);

    // Unfenced writer with the same env + --config-dir prefix is still caught
    const dirtyCrontab = [
      cleanCrontab.trim(),
      '*/7 * * * * ELANOUS_STATE_DIR=~/.elanous-hqstate bun bin/elanous.mjs --config-dir ~/.elanous-hqstate release run --json',
    ].join('\n') + '\n';
    const dirtyAudit = hqFenceAudit({ read: () => dirtyCrontab, loops: () => [], log: (() => undefined) as never });
    expect(dirtyAudit.length).toBe(1);
    expect(dirtyAudit[0]!.recommendedRole).toBe('release-run');
  });

  test('2. transferHq promote dry-run reaches checks ①~⑤ ready using real hqFenceAudit on env+--config-dir crontab', () => {
    const dir = scratch('hq-promote-ready-');
    const now = 500;
    const store = fileLeaseStore(join(dir, 'arbiter', 'lease.json'), () => now);
    store.cas(null, serializeLease({ holder: 'home-host', generation: 4, acquiredAt: now, renewedAt: now, ttlSeconds: 1500 }));
    const standbyCron = [
      '*/5 * * * * ELANOUS_STATE_DIR=~/.elanous-hqstate eln --config-dir ~/.elanous-hqstate hq heartbeat',
      '* * * * * ELANOUS_STATE_DIR=~/.elanous-hqstate bun bin/elanous.mjs --config-dir ~/.elanous-hqstate loop trigger tick --state-root ~/.elanous-hqstate --if-stale 100',
    ].join('\n') + '\n';
    const auditJson = JSON.stringify(hqFenceAudit({ read: () => standbyCron, loops: () => [], log: (() => undefined) as never }));
    expect(auditJson).toBe('[]');

    const run: SshRunner = (host, script) => {
      if (script.includes('fence-audit --json')) {
        return { status: 0, stdout: `${standbyCron}---HQ-AUDIT---\n${auditJson}\n`, stderr: '' };
      }
      if (script.includes('hq fence --role cron --')) {
        return host === 'home-host'
          ? { status: 0, stdout: 'HQ_FENCE_ALLOWED:4\n', stderr: '' }
          : { status: 0, stdout: '', stderr: '' };
      }
      if (script.includes('python3 -')) return { status: 0, stdout: `${host}\n`, stderr: '' };
      return { status: 0, stdout: 'ok\n', stderr: '' };
    };

    const res = transferHq('promote', false, {
      home: 'home-host',
      standby: 'standby-host',
      store,
      run,
      confirm: () => false,
      promote: (host) => ({ ok: true, apply: false, host, lines: [] }),
      journalDir: join(dir, 'journal'),
      reallocatePools: () => 0,
      mirrorCheck: () => ({ ok: true, measurement: 'mirror tag=20261201-141649 age=12s dbs=13/13 lint=0' }),
    });
    expect(res.ok, JSON.stringify(res.steps)).toBe(true);
    expect(res.steps.some((l) => l.status === 'failed')).toBe(false);
    expect(res.steps.some((l) => l.step === '⑤ human confirmation' && l.status === 'ready')).toBe(true);
    expect(res.steps.filter((l) => l.step.startsWith('③ cron fence ') && l.status === 'done' && l.measurement.includes('unfenced=0')).length).toBe(2);
  });

  test('3. survival full runs t2 BEFORE t1 + apply_mirror so mirror trigger rows match HQ (49 stale -> 122 = 122) even when t1 is unchanged', () => {
    const plan = planSurvivalFullOrder();
    expect(plan.order).toEqual(['t2', 't1']);
    expect(plan.forceApplyMirrorOnSameT1).toBe(true);

    const root = scratch('hq-survival-full-');
    const src = join(root, 'hq-state');
    const hqDir = join(root, 'hq');
    const standbyRoot = join(root, 'standby-store');
    const mirrorDir = join(root, 'standby-mirror');
    const standbySeatState = join(root, 'standby-seat-state');
    const workDir = join(root, 'work');
    const bin = join(root, 'bin');
    mkdirSync(bin, { recursive: true });
    // The host CLI must not inspect this synthetic federation or the real host lease.
    writeFileSync(join(bin, 'eln'), '#!/bin/sh\ncase "$*" in "federation lint "*) echo "[]" ;; *) exit 1 ;; esac\n', { mode: 0o755 });
    mkdirSync(join(src, 'release'), { recursive: true });
    mkdirSync(join(src, 'msg'), { recursive: true });
    mkdirSync(join(hqDir, 'seat-state', 'OP', 'tools'), { recursive: true });
    mkdirSync(join(hqDir, 'seat-state', 'K-EAST', 'tools'), { recursive: true });

    // Seed HQ t1 DBs + federation.yaml
    const t1Db = new Database(join(src, 'release', 'features.sqlite'));
    t1Db.exec('CREATE TABLE features (id TEXT PRIMARY KEY); INSERT INTO features VALUES ("HQ-MOVE-TOOLING-FIXES");');
    t1Db.close();
    const msgDb = new Database(join(src, 'msg', 'messages.db'));
    msgDb.exec('CREATE TABLE msg_messages (id INTEGER PRIMARY KEY, body TEXT); INSERT INTO msg_messages VALUES (1, "ok");');
    msgDb.close();
    writeFileSync(join(src, 'federation.yaml'), 'version: 1\n');

    // Seed HQ seat-state tools (safe + forbidden HQ-only/secret)
    writeFileSync(join(hqDir, 'seat-state', 'OP', 'tools', 'safe-check.sh'), '#!/bin/sh\necho safe\n');
    writeFileSync(join(hqDir, 'seat-state', 'K-EAST', 'tools', 'heavy-slot.py'), 'print("slot")\n');
    writeFileSync(join(hqDir, 'seat-state', 'OP', 'tools', 'hq-survival-backup.sh'), '#!/bin/sh\necho hq-only\n');
    writeFileSync(join(hqDir, 'seat-state', 'OP', 'tools', 'rail-launch.sh'), '#!/bin/sh\necho rail-only\n');
    writeFileSync(join(hqDir, 'seat-state', 'OP', 'tools', 'api.token'), 'do-not-sync\n');

    // Initial state: HQ has 49 triggers → first full sync populates mirror with 49 rows
    const hqTriggerDb = join(src, 'graph-trigger-registry.db');
    createTriggerRegistryDb(hqTriggerDb, 49, 45);

    const scriptEnv: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: root,
      PATH: `${bin}:${process.env.PATH}`,
      HQ_BACKUP_SRC: src,
      HQ_BACKUP_HQ: hqDir,
      HQ_BACKUP_LOCAL_MODE: '1',
      HQ_BACKUP_STANDBY_ROOT: standbyRoot,
      HQ_BACKUP_MIRROR: mirrorDir,
      HQ_BACKUP_STANDBY_SEAT_STATE: standbySeatState,
      HQ_BACKUP_WORK: workDir,
    };

    const run1 = spawnSync('bash', [join(REPO, 'scripts', 'hq-survival-backup.sh'), 'full', '--event', 'maint'], {
      cwd: root,
      env: scriptEnv,
      encoding: 'utf8',
    });
    expect(run1.status, run1.stderr).toBe(0);
    const mirrorTriggerDb = join(mirrorDir, 'graph-trigger-registry.db');
    expect(verifyMirrorTriggerParity(hqTriggerDb, mirrorTriggerDb)).toEqual({
      ok: true,
      hqTotal: 49,
      mirrorTotal: 49,
      hqLive: 45,
      mirrorLive: 45,
    });

    // Now HQ registers 73 new triggers (49 -> 122 total, 117 live) WITHOUT changing t1!
    createTriggerRegistryDb(hqTriggerDb, 122, 117);
    const beforeSecondFull = verifyMirrorTriggerParity(hqTriggerDb, mirrorTriggerDb);
    expect(beforeSecondFull.ok).toBe(false);
    expect(beforeSecondFull.hqTotal).toBe(122);
    expect(beforeSecondFull.mirrorTotal).toBe(49);

    // Run `full` again: t2 runs FIRST, then t1 forces apply_mirror despite SAME-CONTENT t1 hash!
    const run2 = spawnSync('bash', [join(REPO, 'scripts', 'hq-survival-backup.sh'), 'full', '--event', 'maint'], {
      cwd: root,
      env: scriptEnv,
      encoding: 'utf8',
    });
    expect(run2.status, run2.stderr).toBe(0);
    expect(run2.stdout.indexOf('t2 OK') < run2.stdout.indexOf('t1 ')).toBe(true);
    expect(run2.stdout).toContain('mirror=applied');

    // Mirror trigger row count now equals HQ exactly (122 total, 117 live)
    expect(verifyMirrorTriggerParity(hqTriggerDb, mirrorTriggerDb)).toEqual({
      ok: true,
      hqTotal: 122,
      mirrorTotal: 122,
      hqLive: 117,
      mirrorLive: 117,
    });

    // Safe tools synced; HQ-only / forbidden tools and secrets strictly excluded
    expect(existsSync(join(standbySeatState, 'OP', 'tools', 'safe-check.sh'))).toBe(true);
    expect(existsSync(join(standbySeatState, 'K-EAST', 'tools', 'heavy-slot.py'))).toBe(true);
    expect(existsSync(join(standbySeatState, 'OP', 'tools', 'hq-survival-backup.sh'))).toBe(false);
    expect(existsSync(join(standbySeatState, 'OP', 'tools', 'rail-launch.sh'))).toBe(false);
    expect(existsSync(join(standbySeatState, 'OP', 'tools', 'api.token'))).toBe(false);
  });

  test('4. standby trigger tools sync handles 25/28 missing tools, backs up modified files without deletes, and excludes HQ-only/secrets', () => {
    const root = scratch('hq-tools-sync-');
    const srcSeat = join(root, 'src-seat-state');
    const dstSeat = join(root, 'dst-seat-state');

    const safeTools = Array.from({ length: 28 }, (_, i) => `OP/tools/trigger-tool-${String(i + 1).padStart(2, '0')}.sh`);
    const forbiddenTools = [
      'OP/tools/hq-survival-backup.sh',
      'OP/tools/rail-promote.sh',
      'RES/tools/cloud-golden-image.sh',
      'RES/tools/image-bake-arm.sh',
      'OP/tools/bot.secret',
    ];
    for (const rel of [...safeTools, ...forbiddenTools]) {
      const full = join(srcSeat, rel);
      mkdirSync(join(full, '..'), { recursive: true });
      writeFileSync(full, `#!/bin/sh\necho "${rel}"\n`);
    }
    // 3 tools already exist on standby (1 with older content to verify backup-on-overwrite)
    for (const rel of safeTools.slice(0, 3)) {
      const full = join(dstSeat, rel);
      mkdirSync(join(full, '..'), { recursive: true });
      writeFileSync(full, rel === safeTools[0] ? '#!/bin/sh\necho old-version\n' : `#!/bin/sh\necho "${rel}"\n`);
    }

    const payloads = [...safeTools, ...forbiddenTools].map((rel) => `cmd: bash ~/hq/seat-state/${rel}`);
    const extracted = extractSeatStateToolRefs(payloads);
    expect(extracted.length).toBe(33);

    const plan = planStandbyTriggerToolsSync({
      referencedRelPaths: extracted,
      existingOnStandby: safeTools.slice(0, 3),
    });
    expect(plan.include.length).toBe(28);
    expect(plan.alreadyPresent.length).toBe(3);
    expect(plan.missing.length).toBe(25);
    expect(plan.excluded.length).toBe(5);
    expect(isForbiddenStandbyToolPath('OP/tools/hq-survival-backup.sh')).toBe(true);
    expect(isForbiddenStandbyToolPath('OP/tools/rail-run.sh')).toBe(true);

    const result = syncStandbyTriggerTools({
      sourceSeatStateDir: srcSeat,
      targetSeatStateDir: dstSeat,
      referencedRelPaths: extracted,
      backupSuffix: '.pre-hqmove-test',
    });
    expect(result.synced.length).toBe(28);
    expect(result.backedUp).toEqual([safeTools[0]!]);
    expect(result.excluded.length).toBe(5);
    expect(existsSync(join(dstSeat, `${safeTools[0]!}.pre-hqmove-test`))).toBe(true);
    for (const rel of forbiddenTools) {
      expect(existsSync(join(dstSeat, rel))).toBe(false);
    }
  });

  test('5. runbook A3 and §7 reflect installed `eln federation up --host` support', () => {
    const runbook = readFileSync(join(REPO, 'docs', 'conductor', 'HQ-STANDBY-SWITCH.md'), 'utf8');
    const program = new Command();
    registerFederationCommands(program);
    const federation = program.commands.find(command => command.name() === 'federation')!;
    const up = federation.commands.find(command => command.name() === 'up')!;
    expect(up.options.map(option => option.flags)).toContain('--host <host>');
    expect(runbook).not.toContain('`--host` 옵션은 없다');
    expect(runbook).not.toContain('그런 옵션은 없다');
    expect(runbook).toContain('eln federation up --host');
  });
});

testSystemUnitRetirement();
