import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadGuardianBackupPlan } from './hq-survival-backup-graph.js';

const REPO = join(import.meta.dir, '..');
const SCRIPT = join(REPO, 'scripts', 'hq-survival-backup.sh');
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

describe('SURVIVAL-BACKUP-CRITPATH-PRUNE-2', () => {
  test('loadGuardianBackupPlan resolves standby host from federation and backup targets from policy YAML', () => {
    const root = scratch('backup-plan-default-');
    const src = join(root, 'src');
    mkdirSync(src, { recursive: true });
    writeFileSync(
      join(src, 'federation.yaml'),
      'hq:\n  authorityLocation: primary-hq\n  standby:\n    cloud: cloud-standby-01\n',
    );

    const plan = loadGuardianBackupPlan({ srcDir: src, repoRoot: REPO });
    expect(plan.peer).toBe('cloud-standby-01');
    expect(plan.t1Sqlite).toContain('release/features.sqlite');
    expect(plan.t1Paths).toContain('federation.yaml');
    expect(plan.t2Sqlite).toContain('graph-trigger-registry.db');
    expect(plan.t2Paths).toContain('loop-agents');
    expect(plan.targets.some((t) => t.path.includes('critpath-prepared'))).toBe(false);
    expect(plan.t2SuccessLimitSec).toBe(21600);
  });

  test('hq-survival-backup.sh reads host and targets from guardian graph resolver without hardcoded paths', () => {
    const scriptCode = readFileSync(SCRIPT, 'utf8')
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('#'))
      .join('\n');
    expect(scriptCode).not.toMatch(/^(?:T1_SQLITE|T1_PATHS|T2_SQLITE|T2_PATHS)=["'][^"']+["']/mu);
    expect(scriptCode).not.toContain('release/features.sqlite');
    expect(scriptCode).not.toContain('graph-trigger-registry.db');
    expect(scriptCode).toContain('hq-survival-backup-graph.ts');

    const root = scratch('backup-script-graph-');
    const src = join(root, 'src');
    const hq = join(root, 'hq');
    mkdirSync(join(src, 'release', '0.4.x', 'critpath-prepared'), { recursive: true });
    mkdirSync(join(src, 'decisions'), { recursive: true });
    mkdirSync(hq, { recursive: true });

    const db = new Database(join(src, 'release', 'features.sqlite'));
    db.exec('CREATE TABLE features (id TEXT PRIMARY KEY); INSERT INTO features VALUES ("PRUNE-2");');
    db.close();
    writeFileSync(join(src, 'decisions', 'd1.json'), '{"ok":true}\n');
    writeFileSync(join(src, 'release', '0.4.x', 'critpath-prepared', 'blob.bin'), 'should-be-pruned\n');

    const graphFile = join(root, 'guardian-backup-graph.json');
    writeFileSync(
      graphFile,
      JSON.stringify([
        { host: 'graph-host-7', path: 'release/features.sqlite', tags: ['backup', 't1', 'sqlite'] },
        { host: 'graph-host-7', path: 'decisions', tags: ['backup', 't1', 'path'] },
        { host: 'graph-host-7', path: 'release/0.4.x/critpath-prepared', tags: ['backup', 't1', 'path'] },
        { host: 'ignored-host', path: 'untagged.txt', tags: [] },
      ]),
    );

    const env: NodeJS.ProcessEnv = {
      NODE_ENV: 'test',
      PATH: process.env.PATH,
      HOME: root,
      HQ_BACKUP_SRC: src,
      HQ_BACKUP_HQ: hq,
      HQ_BACKUP_GRAPH_FILE: graphFile,
      HQ_BACKUP_LOCAL_MODE: '1',
      HQ_BACKUP_WORK: join(root, 'work'),
      HQ_BACKUP_STANDBY_ROOT: join(root, 'standby'),
      HQ_BACKUP_MIRROR: join(root, 'mirror'),
    };

    const targetsRun = spawnSync('bash', [SCRIPT, 'targets'], { cwd: root, env, encoding: 'utf8' });
    expect(targetsRun.status, targetsRun.stderr).toBe(0);
    expect(targetsRun.stdout).toContain('peer=graph-host-7');
    expect(targetsRun.stdout).toContain('t1_sqlite=release/features.sqlite');
    expect(targetsRun.stdout).toContain('t1_paths=decisions');
    expect(targetsRun.stdout).not.toContain('critpath-prepared');
    expect(targetsRun.stdout).not.toContain('untagged.txt');

    const fpRun = spawnSync('bash', [SCRIPT, 'fingerprint'], { cwd: root, env, encoding: 'utf8' });
    expect(fpRun.status, fpRun.stderr).toBe(0);
    expect(fpRun.stdout).toContain('peer=graph-host-7');
    expect(fpRun.stdout).toContain('files=2');
  });
});

test('rejects an empty backup graph before starting a backup', () => {
  const root = scratch('backup-empty-');
  const graph = join(root, 'graph.json');
  writeFileSync(graph, '[]');
  expect(() => loadGuardianBackupPlan({ graphFile: graph, repoRoot: REPO })).toThrow('Backup graph has no backup entries');
  const run = spawnSync('bash', [SCRIPT, 't1'], {
    env: { ...process.env, HQ_BACKUP_GRAPH_FILE: graph, HQ_BACKUP_WORK: join(root, 'work') },
    encoding: 'utf8',
  });
  expect(run.status).not.toBe(0);
  expect(run.stderr).toContain('Backup graph has no backup entries');
  expect(() => readFileSync(join(root, 'work', 'LEDGER.tsv'))).toThrow();
});

test('pruned-away graph refuses real t2 before publish or success ledger', () => {
  const root = scratch('backup-pruned-empty-');
  const graph = join(root, 'graph.json');
  const work = join(root, 'work');
  const standby = join(root, 'standby');
  writeFileSync(graph, JSON.stringify([
    { host: 'test-standby', path: 'release/critpath-prepared', tags: ['backup', 't2', 'path'] },
  ]));
  expect(() => loadGuardianBackupPlan({ graphFile: graph, repoRoot: REPO })).toThrow(
    'Backup graph has no backup targets after pruning',
  );

  const run = spawnSync('bash', [SCRIPT, 't2'], {
    env: {
      ...process.env,
      HOME: root,
      HQ_BACKUP_GRAPH_FILE: graph,
      HQ_BACKUP_WORK: work,
      HQ_BACKUP_LOCAL_MODE: '1',
      HQ_BACKUP_STANDBY_ROOT: standby,
    },
    encoding: 'utf8',
  });
  expect(run.status).not.toBe(0);
  expect(run.stderr).toContain('Backup graph has no backup targets after pruning');
  expect(() => readFileSync(join(work, 'LEDGER.tsv'))).toThrow();
  expect(() => readFileSync(join(standby, 't2', 'latest'))).toThrow();
});
