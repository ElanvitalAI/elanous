import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Command } from 'commander';
import { prepareRemote } from '../../../../scripts/release-loop/prepare-remote.js';
import { registerReleaseGraphCommands } from '../../../cli/release-graph-cli.js';
import {
  createRehearsal,
  defaultDetect,
  loadRun,
  rehearsalKey,
  rehearsalReceiptPath,
  tickRelease,
  type ExecDeps,
} from '../../../release-loop/release-graph-exec.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'REMEASURE-RUNS-PREPARE-AGAIN';
const OLD_SHA = '1111111111111111111111111111111111111111';
const NEW_SHA = '2222222222222222222222222222222222222222';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id,
    title: 'A rehearsal measured again runs its prepare step and its receipt holds only results of the new commit',
    async run(ctx) {
      const stateRoot = mkdtempSync(join(ctx.universeRoot, 'remeasure-prepare-'));
      const prevState = process.env.ELANOUS_STATE_DIR;
      process.env.ELANOUS_STATE_DIR = stateRoot;
      try {
        const version = '0.4.28';
        const rk = rehearsalKey(version);
        let now = new Date('2026-12-23T12:00:00.000Z');
        const clock = {
          rehearsalAt: '2026-12-23T13:00:00.000Z',
          cutAt: '2026-12-23T14:00:00.000Z',
          publishAt: '2026-12-23T16:00:00.000Z',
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

        const initialRun = loadRun(stateRoot, rk)!;
        const home = dirname(initialRun.prepDir);
        let mainCommit = OLD_SHA;
        let rehearsalPasses = false;
        let pid = 2000;
        const started: string[] = [];
        const preparedShas: string[] = [];
        const mail: { to: string; body: string }[] = [];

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
          detect: defaultDetect({ seatState: join(stateRoot, 'seat-state'), repo: planOptions.repo }),
          start: (step, _cmd, logPath, rcPath) => {
            const p = ++pid;
            started.push(step.id);
            if (step.id === 'cut') {
              mkdirSync(home, { recursive: true });
              writeFileSync(join(home, 'cut.sha'), `${mainCommit}\n`);
            }
            if (step.id === 'prepare') {
              const sha = readFileSync(join(home, 'cut.sha'), 'utf8').trim();
              const res = prepareRemote({
                version,
                sha,
                out: initialRun.prepDir,
                hosts: ['sim-gate'],
                mirror: '~/mirror',
                log: () => {},
                exec: (cmd, argv, input) => {
                  if (cmd === 'ssh') {
                    return input?.includes('worktree remove')
                      ? { status: 0, stdout: '', stderr: '' }
                      : { status: 0, stdout: 'PREPARE_REMOTE_DIR=/tmp/sim\nPREPARE_REMOTE_OK=/tmp/sim/prep\n', stderr: '' };
                  }
                  if (cmd === 'rsync') {
                    const dest = argv.at(-1)!;
                    mkdirSync(dest, { recursive: true });
                    writeFileSync(join(dest, 'release.json'), JSON.stringify({ version, sourceCommit: sha }));
                    preparedShas.push(sha);
                    return { status: 0, stdout: '', stderr: '' };
                  }
                  return { status: 1, stdout: '', stderr: 'unexpected command' };
                },
              });
              writeFileSync(logPath, `prepare commit=${sha} ok=${res.ok}\n`);
              writeFileSync(rcPath, res.ok ? '0\n' : '1\n');
              return p;
            }
            const exit = step.id === 'rehearsal' && !rehearsalPasses ? 1 : 0;
            writeFileSync(logPath, `commit=${mainCommit} step=${step.id} exit=${exit}\n`);
            writeFileSync(rcPath, `${exit}\n`);
            return p;
          },
          alive: () => false,
          post: (to, _kind, body) => {
            mail.push({ to, body });
            return `msg#${mail.length}`;
          },
          planOptions,
        };

        // 1. Initial rehearsal on OLD_SHA fails at rehearsal after prepare wrote release.json.
        now = new Date('2026-12-23T13:00:00.000Z');
        for (let m = 0; m < 20 && !loadRun(stateRoot, rk)?.done; m += 1) {
          await tickRelease(rk, deps);
          now = new Date(now.getTime() + 60_000);
        }
        const beforeReceipt = JSON.parse(readFileSync(rehearsalReceiptPath(version, stateRoot), 'utf8')) as {
          ok: boolean;
          cutSha: string | null;
          productFailures: string[];
        };

        // 2. Main moves to NEW_SHA; old release.json is still on disk. Run official remeasure CLI.
        mainCommit = NEW_SHA;
        rehearsalPasses = true;
        started.length = 0;
        preparedShas.length = 0;
        now = new Date('2026-12-23T13:30:00.000Z');
        const program = new Command();
        const release = program.command('release');
        registerReleaseGraphCommands(release, {
          stateRoot,
          exec: () => deps,
          sleep: async () => {
            now = new Date(now.getTime() + 60_000);
          },
        });
        await program.parseAsync(['release', 'graph', 'remeasure', version, 'rehearsal'], { from: 'user' });

        const afterReceiptText = readFileSync(rehearsalReceiptPath(version, stateRoot), 'utf8');
        const afterReceipt = JSON.parse(afterReceiptText) as {
          ok: boolean;
          cutSha: string | null;
          productFailures: string[];
          rehearsalFaults: string[];
          steps: { step: string; status: string; exit: number | null; warnings: string[]; fault: string | null }[];
        };
        const afterManifest = JSON.parse(readFileSync(join(initialRun.prepDir, 'release.json'), 'utf8')) as {
          sourceCommit?: string;
        };

        ctx.recorder.event('remeasure.prepare.again', {
          beforeReceipt,
          started,
          preparedShas,
          afterManifest,
          afterReceipt,
        });

        const failures: string[] = [];
        if (beforeReceipt.ok !== false || beforeReceipt.cutSha !== OLD_SHA || beforeReceipt.productFailures.join(',') !== 'rehearsal') {
          failures.push(`initial rehearsal did not fail on old commit as expected: ${JSON.stringify(beforeReceipt)}`);
        }
        if (!started.includes('cut') || !started.includes('prepare') || !started.includes('rehearsal')) {
          failures.push(`remeasure did not re-run cut/prepare/rehearsal: started=${started.join(',')}`);
        }
        if (preparedShas.join(',') !== NEW_SHA || afterManifest.sourceCommit !== NEW_SHA) {
          failures.push(`prepare did not run on new commit: preparedShas=${preparedShas.join(',')} manifest=${afterManifest.sourceCommit ?? 'missing'}`);
        }
        if (afterReceipt.ok !== true || afterReceipt.cutSha !== NEW_SHA || afterReceipt.productFailures.length > 0 || afterReceipt.rehearsalFaults.length > 0) {
          failures.push(`remeasure receipt did not pass cleanly on new commit: ${JSON.stringify(afterReceipt)}`);
        }
        if (afterReceiptText.includes(OLD_SHA) || afterReceipt.steps.some(s => s.status !== 'done' || s.exit !== 0 || s.fault !== null || s.warnings.length > 0)) {
          failures.push(`receipt still holds old result: ${afterReceiptText}`);
        }
        if (failures.length > 0) {
          return simWorldFailure(failures[0]!, failures.join(' | '));
        }
        return { ok: true };
      } finally {
        if (prevState === undefined) delete process.env.ELANOUS_STATE_DIR;
        else process.env.ELANOUS_STATE_DIR = prevState;
        rmSync(stateRoot, { recursive: true, force: true });
      }
    },
  },
];
