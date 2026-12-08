import { Database } from 'bun:sqlite';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');
const SCRIPT_PATH = join(REPO_ROOT, 'scripts', 'hq-survival-backup.sh');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LIVE-BACKUP',
  title: 'Live backup uses graph-resolved host and paths',
  async run(ctx) {
    const src = join(ctx.universeRoot, 'src');
    const hq = join(ctx.universeRoot, 'hq');
    const work = join(ctx.universeRoot, 'work');
    const standbyRoot = join(ctx.universeRoot, 'standby');
    const mirror = join(ctx.universeRoot, 'mirror');

    mkdirSync(join(src, 'release', '0.4.x', 'critpath-prepared'), { recursive: true });
    mkdirSync(join(src, 'decisions'), { recursive: true });
    mkdirSync(hq, { recursive: true });

    using db = new Database(join(src, 'release', 'features.sqlite'));
    db.exec('CREATE TABLE features (id TEXT PRIMARY KEY); INSERT INTO features VALUES ("SURVIVAL-BACKUP-CRITPATH-PRUNE-2");');
    writeFileSync(join(src, 'decisions', 'policy.json'), '{"graph":"resolved"}\n');
    writeFileSync(join(src, 'release', '0.4.x', 'critpath-prepared', 'large.bin'), 'excluded\n');
    writeFileSync(join(src, 'scratch.tmp'), 'not-tagged\n');

    const graphFile = join(ctx.universeRoot, 'guardian-graph.json');
    writeFileSync(
      graphFile,
      JSON.stringify([
        { host: 'sim-standby-host', path: 'release/features.sqlite', tags: ['backup', 't1', 'sqlite'] },
        { host: 'sim-standby-host', path: 'decisions', tags: ['backup', 't1', 'path'] },
        { host: 'sim-standby-host', path: 'release/0.4.x/critpath-prepared', tags: ['backup', 't1', 'path'] },
        { host: 'sim-ignored-host', path: 'scratch.tmp', tags: [] },
      ]),
    );

    const scriptEnv: NodeJS.ProcessEnv = {
      NODE_ENV: 'test',
      PATH: process.env.PATH,
      HOME: ctx.universeRoot,
      HQ_BACKUP_SRC: src,
      HQ_BACKUP_HQ: hq,
      HQ_BACKUP_GRAPH_FILE: graphFile,
      HQ_BACKUP_LOCAL_MODE: '1',
      HQ_BACKUP_STANDBY_ROOT: standbyRoot,
      HQ_BACKUP_MIRROR: mirror,
      HQ_BACKUP_WORK: work,
      HQ_BACKUP_TAG: 'sim-live-backup',
    };

    const targets = spawnSync('bash', [SCRIPT_PATH, 'targets'], {
      cwd: ctx.universeRoot,
      env: scriptEnv,
      encoding: 'utf8',
      timeout: 15_000,
    });
    if (targets.status !== 0) {
      return { ok: false, diff: `targets failed: ${targets.stderr || targets.stdout}` };
    }

    const t1 = spawnSync('bash', [SCRIPT_PATH, 't1', '--event', 'sim'], {
      cwd: ctx.universeRoot,
      env: scriptEnv,
      encoding: 'utf8',
      timeout: 15_000,
    });
    if (t1.status !== 0) {
      return { ok: false, diff: `t1 failed: ${t1.stderr || t1.stdout}` };
    }

    const scriptCode = readFileSync(SCRIPT_PATH, 'utf8')
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('#'))
      .join('\n');
    const hardcodedLists = /^(?:T1_SQLITE|T1_PATHS|T2_SQLITE|T2_PATHS)=["'][^"']+["']/mu.test(scriptCode)
      || scriptCode.includes('release/features.sqlite')
      || scriptCode.includes('graph-trigger-registry.db');
    const hasResolvedPeer = targets.stdout.includes('peer=sim-standby-host');
    const hasExpectedPaths = targets.stdout.includes('t1_sqlite=release/features.sqlite')
      && targets.stdout.includes('t1_paths=decisions');
    const prunedCritpath = !targets.stdout.includes('critpath-prepared')
      && !existsSync(join(mirror, 'release', '0.4.x', 'critpath-prepared'));
    const mirrorApplied = t1.stdout.includes('mirror=applied')
      && existsSync(join(mirror, 'release', 'features.sqlite'))
      && existsSync(join(mirror, 'decisions', 'policy.json'))
      && !existsSync(join(mirror, 'scratch.tmp'));

    const summary = {
      hasResolvedPeer,
      hasExpectedPaths,
      prunedCritpath,
      mirrorApplied,
      hardcodedLists,
    };
    ctx.recorder.event('backup.targets.resolved', summary);

    const ok = hasResolvedPeer && hasExpectedPaths && prunedCritpath && mirrorApplied && !hardcodedLists;
    return ok
      ? { ok: true, measurement: 'Live backup resolved host sim-standby-host and targets without critpath-prepared' }
      : { ok: false, diff: `Checks=${JSON.stringify(summary)} Targets=${targets.stdout} T1=${t1.stdout}` };
  },
}];
