// SURVIVAL-BACKUP-CRITPATH-PRUNE-3 — Fingerprint finishes within 30 seconds without critpath-prepared.
import { Database } from 'bun:sqlite';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { SimWorldScenario } from '../types.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');
const SCRIPT_PATH = join(REPO_ROOT, 'scripts', 'hq-survival-backup.sh');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FINGERPRINT-RUNTIME',
    title: 'Fingerprint finishes within 30 seconds without critpath-prepared',
    async run(ctx) {
      const src = join(ctx.universeRoot, 'src');
      const hq = join(ctx.universeRoot, 'hq');
      const work = join(ctx.universeRoot, 'work');
      mkdirSync(join(src, 'release', '0.4.x', 'critpath-prepared'), { recursive: true });
      mkdirSync(join(src, 'decisions', 'critpath-prepared'), { recursive: true });
      mkdirSync(join(src, 'decisions', 'critpath-prepared-copy'), { recursive: true });
      mkdirSync(hq, { recursive: true });

      const db = new Database(join(src, 'release', 'features.sqlite'));
      try {
        db.exec('CREATE TABLE features (id TEXT PRIMARY KEY); INSERT INTO features VALUES ("SURVIVAL-BACKUP-CRITPATH-PRUNE-3");');
      } finally {
        db.close();
      }
      writeFileSync(join(src, 'decisions', 'policy.json'), '{"graph":"resolved"}\n');
      writeFileSync(join(src, 'decisions', 'critpath-prepared-copy', 'keep.json'), '{"keep":true}\n');
      writeFileSync(join(src, 'decisions', 'critpath-prepared', 'nested-heavy.bin'), 'excluded\n');
      writeFileSync(join(src, 'release', '0.4.x', 'critpath-prepared', 'large.bin'), 'excluded\n');

      const graphFile = join(ctx.universeRoot, 'guardian-graph.json');
      writeFileSync(
        graphFile,
        JSON.stringify([
          { host: 'sim-fp-host', path: 'release/features.sqlite', tags: ['backup', 't1', 'sqlite'] },
          { host: 'sim-fp-host', path: 'decisions', tags: ['backup', 't1', 'path'] },
          { host: 'sim-fp-host', path: 'release/0.4.x/critpath-prepared', tags: ['backup', 't1', 'path'] },
        ]),
      );

      const targetsFile = join(work, 'fingerprint-targets.txt');
      const ledgerFile = join(work, 'LEDGER.tsv');
      const env: NodeJS.ProcessEnv = {
        NODE_ENV: 'test',
        PATH: process.env.PATH,
        HOME: ctx.universeRoot,
        HQ_BACKUP_SRC: src,
        HQ_BACKUP_HQ: hq,
        HQ_BACKUP_GRAPH_FILE: graphFile,
        HQ_BACKUP_LOCAL_MODE: '1',
        HQ_BACKUP_WORK: work,
        HQ_BACKUP_LEDGER: ledgerFile,
        HQ_BACKUP_FINGERPRINT_TARGETS: targetsFile,
        HQ_BACKUP_STANDBY_ROOT: join(ctx.universeRoot, 'standby'),
        HQ_BACKUP_MIRROR: join(ctx.universeRoot, 'mirror'),
      };

      const targetsRun = spawnSync('bash', [SCRIPT_PATH, 'targets'], {
        cwd: ctx.universeRoot,
        env,
        encoding: 'utf8',
        timeout: 15_000,
      });
      if (targetsRun.status !== 0) {
        return { ok: false, diff: `targets failed: ${targetsRun.stderr || targetsRun.stdout}` };
      }

      const t0 = performance.now();
      const fpRun = spawnSync('bash', [SCRIPT_PATH, 'fingerprint'], {
        cwd: ctx.universeRoot,
        env,
        encoding: 'utf8',
        timeout: 30_000, // 출처: #44273 SURVIVAL-BACKUP-CRITPATH-PRUNE-3 doneCriterion
      });
      const elapsedMs = performance.now() - t0;
      if (fpRun.status !== 0) {
        return { ok: false, diff: `fingerprint failed: ${fpRun.stderr || fpRun.stdout}` };
      }

      const recordedTargets = existsSync(targetsFile)
        ? readFileSync(targetsFile, 'utf8').split('\n').filter(Boolean)
        : [];
      const hasLedgerRow = existsSync(ledgerFile)
        && readFileSync(ledgerFile, 'utf8').includes('\tfingerprint\tOK\t');

      const observed = {
        elapsedWithinBudget: elapsedMs < 30_000, // 출처: #44273 SURVIVAL-BACKUP-CRITPATH-PRUNE-3 doneCriterion
        peerOk: fpRun.stdout.includes('peer=sim-fp-host') && fpRun.stdout.includes('files=3'),
        hasCritpathInTargetsCmd: targetsRun.stdout.includes('critpath-prepared'),
        hasCritpathInRecordedTargets: recordedTargets.some((line) => /(?:^|\/)critpath-prepared(?:\/|$)/u.test(line)),
        recordedTargets,
        hasLedgerRow,
      };
      const expected = {
        elapsedWithinBudget: true,
        peerOk: true,
        hasCritpathInTargetsCmd: false,
        hasCritpathInRecordedTargets: false,
        recordedTargets: [
          'decisions/critpath-prepared-copy/keep.json',
          'decisions/policy.json',
          'release/features.sqlite',
        ],
        hasLedgerRow: true,
      };
      ctx.recorder.event('survival-backup.fingerprint-runtime', { ...observed, elapsedMs: Math.round(elapsedMs) });
      if (!isDeepStrictEqual(observed, expected)) {
        return { ok: false, diff: `expected ${JSON.stringify(expected)}; observed ${JSON.stringify(observed)}` };
      }
      return { ok: true };
    },
  },
];
