// Exercise the release graph with fake step processes, including its persisted rehearsal receipt.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRehearsal, createRun, loadRun, rehearsalReceiptPath, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const clock = { rehearsalAt: '2026-12-20T13:00:00.000Z', cutAt: '2026-12-20T19:00:00.000Z', publishAt: '2026-12-20T21:00:00.000Z' };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REHEARSAL-REFUSAL-IS-NOT-A-PRODUCT-FAILURE',
  title: 'A refused rehearsal is not a product failure',
  async run(ctx) {
    for (const [measured, failedStep, status] of [[false, 'pregate', 'RED'], [false, 'prepare', 'REFUSED'], [true, 'pregate', 'RED']] as const) {
      const root = join(ctx.universeRoot, measured ? 'measured' : `refused-${failedStep}`);
      mkdirSync(root, { recursive: true });
      const version = measured ? '0.4.29' : '0.4.28';
      const plan = { seatState: root, repo: root, instanceRoot: root, pregateHosts: ['sim-host'], railHqHost: null, cli: 'elanous' };
      let now = new Date(clock.rehearsalAt);
      const started: string[] = [];
      let rehearsal = true;
      const deps: ExecDeps = {
        now: () => now, stateRoot: root, mode: () => 'live', planOptions: plan,
        detect: async () => null,
        probes: { now: () => now, watch: async () => null, mtimeMs: () => null,
          readJson: path => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } },
          readLines: () => [], cells: async () => [], idleSeats: async () => [], landedCount: async () => 0,
          handsUpCount: async () => 0, publishedVersions: async () => [], installedVersion: async () => null },
        start: (step, _cmd, logPath, rcPath) => {
          started.push(step.id);
          const failed = rehearsal && step.id === failedStep;
          writeFileSync(logPath, failed ? JSON.stringify({ status, failure: 'RELEASE_REF_MISMATCH', stages: measured ? ['focused'] : [] }) + '\n' : 'ok\n');
          writeFileSync(rcPath, failed ? '1\n' : '0\n');
          return 42;
        }, alive: () => false, post: () => 'sim-card',
      };
      createRehearsal(root, { version, clock }, now, plan);
      for (let i = 0; i < 30; i++) { await tickRelease(`${version}-rehearsal`, deps); now = new Date(now.getTime() + 60_000); }
      const receipt = JSON.parse(readFileSync(rehearsalReceiptPath(version, root), 'utf8')) as { productFailures: string[]; rehearsalFaults: string[] };
      ctx.recorder.event('rehearsal.receipt', { measured, ...receipt });
      if (receipt.productFailures.join(',') !== (measured ? 'pregate' : '') || receipt.rehearsalFaults.join(',') !== (measured ? '' : failedStep)) {
        return simWorldFailure(`measured=${measured} product=${receipt.productFailures} rehearsal=${receipt.rehearsalFaults}`, 'rehearsal classification incorrect');
      }
      rehearsal = false; started.length = 0; now = new Date(clock.cutAt);
      createRun(root, { version, quick: true, clock, notesFile: join(root, 'notes.md'), prepDir: join(root, 'prep') }, now, plan);
      for (let i = 0; i < 5; i++) { await tickRelease(version, deps); now = new Date(now.getTime() + 60_000); }
      const run = loadRun(root, version)!;
      ctx.recorder.event('rehearsal.cut', { measured, hardStop: run.hardStop, cutStarted: started.includes('cut') });
      if (measured ? run.hardStop?.step !== 'cut' || started.includes('cut') : run.hardStop !== null || !started.includes('cut')) {
        return simWorldFailure(`measured=${measured} stop=${run.hardStop?.step} started=${started}`, 'real cut verdict incorrect');
      }
    }
    return { ok: true, summary: 'Refused rehearsal warns; measured failure holds the cut.' };
  },
}];
