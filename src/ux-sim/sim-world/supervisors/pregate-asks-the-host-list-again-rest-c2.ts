import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
// An unavailable placement list is an unmeasured rehearsal fault, not a product failure.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createRehearsal,
  loadRun,
  rehearsalKey,
  rehearsalReceiptPath,
  rehearsalCutVerdict,
  tickRelease,
  type ExecDeps,
} from '../../../release-loop/release-graph-exec.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ID = 'PREGATE-ASKS-THE-HOST-LIST-AGAIN-REST-C2';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: ID,
    title: 'Unanswered pregate host list warns without holding the cut',
    async run(ctx) {
      const stateRoot = mkdtempSync(join(ctx.universeRoot, 'rehearsal-call-retry-'));
      const prevState = process.env.ELANOUS_STATE_DIR;
      process.env.ELANOUS_STATE_DIR = stateRoot;
      try {
        const version = '0.4.28';
        const rk = rehearsalKey(version);
        let now = new Date('2026-12-25T13:00:00.000Z');
        const clock = {
          rehearsalAt: '2026-12-25T13:00:00.000Z',
          cutAt: '2026-12-25T14:00:00.000Z',
          publishAt: '2026-12-25T16:00:00.000Z',
        };
        const planOptions = {
          repo: join(stateRoot, 'repo'),
          versionNotes: join(stateRoot, 'notes.md'),
          pregateHosts: ['sim-host'],
          pregateHost: 'sim-host',
        };
        mkdirSync(planOptions.repo, { recursive: true });
        writeFileSync(planOptions.versionNotes, '# notes\n');
        createRehearsal(stateRoot, { version, clock }, now, planOptions);

        const cli = join(stateRoot, 'facts-cli');
        writeFileSync(cli, '#!/bin/sh\nexit 1\n', { mode: 0o700 });
        const repo = resolve(import.meta.dir, '../../../..');
        const admission = spawnSync('python3', ['-B', '-c', 'import pregate; pregate.load_host_admission()'], {
          cwd: join(repo, 'seat-state/RES/tools'), env: { ...process.env, RES_FACTS_CLI: cli }, encoding: 'utf8' });
        let pid = 2000;
        let relPostAttempts = 0;
        const delivered: { to: string; kind: string; body: string }[] = [];
        const deps: ExecDeps = {
          now: () => now,
          stateRoot,
          mode: () => 'live',
          probes: {
            now: () => now,
            watch: async () => null,
            mtimeMs: () => null,
            readJson: () => null,
            readLines: () => [],
            cells: async () => [],
            idleSeats: async () => [],
            landedCount: async () => 0,
            handsUpCount: async () => 0,
            publishedVersions: async () => [],
            installedVersion: async () => null,
          },
          detect: async () => null,
          start: (step, _cmd, logPath, rcPath) => {
            const p = ++pid;
            if (step.id === 'pregate') {
              writeFileSync(logPath, admission.stderr);
              writeFileSync(rcPath, `${admission.status}\n`);
            } else {
              writeFileSync(logPath, `start ${step.id}\n`);
              writeFileSync(rcPath, '0\n');
            }
            return p;
          },
          alive: () => false,
          post: (to, kind, body) => {
            if (to === 'REL' && body.includes('real cut will be blocked')) {
              relPostAttempts += 1;
              if (relPostAttempts === 1) throw new Error('mail store busy: connection refused');
            }
            delivered.push({ to, kind, body });
            return `msg#${delivered.length}`;
          },
          planOptions,
        };

        for (let m = 0; m < 30 && !loadRun(stateRoot, rk)?.done; m += 1) {
          await tickRelease(rk, deps);
          now = new Date(now.getTime() + 60_000);
        }

        const receipt = JSON.parse(readFileSync(rehearsalReceiptPath(version, stateRoot), 'utf8'));
        const row = receipt.steps.find((r: { step: string }) => r.step === 'pregate');
        const verdict = rehearsalCutVerdict(receipt, null);
        const checks = {
          admissionFailed: admission.status === 2 && admission.stderr.includes('PREGATE_WORLD_FACTS_FAILED'),
          completed: loadRun(stateRoot, rk)?.done === true,
          notMeasured: row?.measurement === 'not measured',
          rehearsalFault: row?.fault === 'rehearsal' && JSON.stringify(receipt.rehearsalFaults) === '["pregate"]',
          notProduct: JSON.stringify(receipt.productFailures) === '[]',
          warning: verdict.warning === 'rehearsal fault (pregate) — warning, cut not held',
          noHold: verdict.hold === false,
        };
        ctx.recorder.event('rehearsal.receipt', { row, verdict, checks });
        if (Object.values(checks).every(Boolean)) return { ok: true };
        return simWorldFailure('unanswered host list was not an advisory unmeasured rehearsal fault', JSON.stringify({ row, verdict, checks }));
      } finally {
        if (prevState === undefined) delete process.env.ELANOUS_STATE_DIR;
        else process.env.ELANOUS_STATE_DIR = prevState;
        rmSync(stateRoot, { recursive: true, force: true });
      }
    },
  },
];
