// LOOP-STATUS-CHECK-REFUSES-ITS-OWN-HOME — Scheduled loop status check accepts HQ home symlink target while rejecting isolated links
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { realRunBash, runGraph } from '../../../graph-runner/runner.js';
import { candidateTriggerYaml, classifyCrontab, HOST_SCHEDULE_RECIPES_YAML, loadHostSchedulePolicy } from '../../../loops/host-schedule-migrate.js';
import { evaluatePredicate, type ConditionProbes } from '../../../loops/trigger-conditions.js';
import { expandTemplate, readTriggerDecl } from '../../../loops/trigger-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ID = 'LOOP-STATUS-CHECK-REFUSES-ITS-OWN-HOME';
const REPO = resolve(import.meta.dir, '../../../..');

function probeSchedulesDb(home: string, stateDir: string, pathEnv: string) {
  return spawnSync(
    process.execPath,
    ['-e', `import { schedulesDbPath } from './src/domains/schedule-registry.ts'; console.log(schedulesDbPath());`],
    {
      cwd: REPO,
      encoding: 'utf8',
      env: {
        HOME: home,
        ELANOUS_STATE_DIR: stateDir,
        ELANOUS_STATE_DIR_SOURCE: 'explicit',
        ELANOUS_CONFIG_DIR: stateDir,
        PATH: pathEnv,
        TMPDIR: home,
        NODE_ENV: 'production',
      },
    },
  );
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: ID,
    title: 'Scheduled loop status check accepts HQ home symlink target while rejecting isolated links',
    async run(ctx) {
      const root = mkdtempSync(join(ctx.universeRoot, 'loop-home-'));
      const savedEnv = {
        HOME: process.env.HOME,
        ELANOUS_STATE_DIR: process.env.ELANOUS_STATE_DIR,
        ELANOUS_STATE_DIR_SOURCE: process.env.ELANOUS_STATE_DIR_SOURCE,
        ELANOUS_CONFIG_DIR: process.env.ELANOUS_CONFIG_DIR,
        ELANOUS_RUNTIME_ROOT: process.env.ELANOUS_RUNTIME_ROOT,
        NODE_ENV: process.env.NODE_ENV,
        PATH: process.env.PATH,
      };
      try {
        const home = join(root, 'home');
        const hqState = join(home, '.elanous-hqstate');
        const dotElanous = join(home, '.elanous');
        const seatState = join(home, 'elanous-hq', 'seat-state');
        const fakeBin = join(root, 'bin');
        mkdirSync(join(hqState, 'logs'), { recursive: true });
        mkdirSync(seatState, { recursive: true });
        mkdirSync(fakeBin, { recursive: true });
        symlinkSync(hqState, dotElanous);

        const fakeCrontab = join(fakeBin, 'crontab');
        writeFileSync(fakeCrontab, '#!/bin/sh\nexit 0\n', 'utf8');
        chmodSync(fakeCrontab, 0o755);
        const pathEnv = `${fakeBin}:${savedEnv.PATH ?? ''}`;

        process.env.HOME = home;
        process.env.ELANOUS_STATE_DIR = hqState;
        process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
        process.env.ELANOUS_CONFIG_DIR = hqState;
        process.env.ELANOUS_RUNTIME_ROOT = REPO;
        (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
        process.env.PATH = pathEnv;

        const triggerDir = join(root, 'triggers');
        mkdirSync(triggerDir, { recursive: true });
        writeFileSync(join(triggerDir, 'recipes.yaml'), HOST_SCHEDULE_RECIPES_YAML, 'utf8');

        const policy = loadHostSchedulePolicy(REPO);
        const elanousEntry = join(REPO, 'bin', 'elanous.mjs');
        const crontabLine = `*/5 * * * * ${process.execPath} ${elanousEntry} loop status --all --notify --json > {stateRoot}/logs/loop-check.json`;
        const classified = classifyCrontab(crontabLine, policy, { home });
        const row = classified.rows[0];
        if (!row) return simWorldFailure('classify-failed', 'no trigger row classified');
        const graphPath = join(triggerDir, `${row.graphId}.yaml`);
        writeFileSync(graphPath, candidateTriggerYaml(row, policy), 'utf8');

        const windows = [
          '2026-12-25T03:00:00.000Z',
          '2026-12-25T03:05:00.000Z',
          '2026-12-25T03:10:00.000Z',
        ];
        const statuses: string[] = [];
        for (let i = 0; i < windows.length; i++) {
          const res = await runGraph(graphPath, {
            runId: `loop-status-${i + 1}`,
            quiet: true,
            deps: {
              root: hqState,
              runBash: realRunBash(() => true),
            },
            input: {
              graphId: row.graphId!,
              window: windows[i]!,
              stage: 'live',
              attempt: 1,
              shadowDir: join(hqState, 'shadow'),
              vars: { stateRoot: hqState, seatState },
            },
          });
          statuses.push(res.status);
        }

        const ledgerPath = join(hqState, 'loops', 'host-schedule', 'runs.jsonl');
        const ledgerRows = existsSync(ledgerPath)
          ? readFileSync(ledgerPath, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>)
          : [];

        const loopCheckPath = join(hqState, 'logs', 'loop-check.json');
        const loopCheckSize = existsSync(loopCheckPath) ? statSync(loopCheckPath).size : 0;
        let loopCheckParsed: Record<string, unknown> | null = null;
        if (loopCheckSize > 0) {
          try { loopCheckParsed = JSON.parse(readFileSync(loopCheckPath, 'utf8')) as Record<string, unknown>; }
          catch { loopCheckParsed = null; }
        }

        const absentDecl = readTriggerDecl(join(REPO, 'graphs/triggers/loop-status-notify-absent.yaml'), REPO);
        const now = new Date();
        const probes: ConditionProbes = {
          now: () => now,
          mtimeMs: (p) => { try { return statSync(p).mtimeMs; } catch { return null; } },
          readJson: () => null,
          readLines: () => [],
          cells: async () => [],
          idleSeats: async () => [],
          landedCount: async () => 0,
          handsUpCount: async () => 0,
          publishedVersions: async () => [],
          installedVersion: async () => null,
          watch: async () => null,
        };
        const absentCheck = await evaluatePredicate(absentDecl.condition!.predicate, probes, {
          expand: s => expandTemplate(s, { stateRoot: hqState, seatState }, windows[2]!),
          sinceIso: windows[0]!,
        });

        const isoDirectLink = join(root, 'iso-direct-link');
        symlinkSync(dotElanous, isoDirectLink);
        const directRefused = probeSchedulesDb(home, isoDirectLink, pathEnv);

        const isoParentLink = join(root, 'iso-parent-link');
        symlinkSync(home, isoParentLink);
        const parentRefused = probeSchedulesDb(home, join(isoParentLink, '.elanous-hqstate'), pathEnv);

        ctx.recorder.event('loop.status.check', {
          statuses,
          ledgerOk: ledgerRows.map(r => r.outcome),
          loopCheckSize,
          absentMet: absentCheck.met,
          directRc: directRefused.status,
          parentRc: parentRefused.status,
        });

        if (statuses.length !== 3 || !statuses.every(s => s === 'done')) {
          return simWorldFailure('three-consecutive-done', JSON.stringify({ statuses, ledgerRows }));
        }
        if (ledgerRows.length !== 3 || !ledgerRows.every(r => r.outcome === 'ok' && r.exitCode === 0)) {
          return simWorldFailure('ledger-rows-ok', JSON.stringify(ledgerRows));
        }
        if (loopCheckSize <= 0 || !loopCheckParsed || !Array.isArray(loopCheckParsed.results) || typeof loopCheckParsed.counts !== 'object') {
          return simWorldFailure('loop-check-nonempty', JSON.stringify({ loopCheckSize, loopCheckParsed }));
        }
        if (absentCheck.met !== false) {
          return simWorldFailure('absent-trigger-quiet', JSON.stringify(absentCheck));
        }
        if (directRefused.status === 0 || !directRefused.stderr.includes('symlink')) {
          return simWorldFailure('isolated-direct-link-refused', JSON.stringify({ status: directRefused.status, stderr: directRefused.stderr }));
        }
        if (parentRefused.status === 0 || !parentRefused.stderr.includes('운영 집')) {
          return simWorldFailure('isolated-parent-link-refused', JSON.stringify({ status: parentRefused.status, stderr: parentRefused.stderr }));
        }

        return { ok: true };
      } finally {
        for (const [k, v] of Object.entries(savedEnv)) {
          if (v === undefined) delete (process.env as Record<string, string | undefined>)[k];
          else (process.env as Record<string, string | undefined>)[k] = v;
        }
        rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      }
    },
  },
];
