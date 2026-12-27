// PR #46043 review A: exercise timeout salvage through the real batch and child driver.
// All git, process and rules operations are synthetic; no network or live worker is used.
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createChildHarnessFleetDriver, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { runFleetBatch, type FleetBatchPolicy, type RunFleetBatchInput } from '../../../worker/fleet-batch.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-45596-PROOF',
  title: 'Timeout salvage runs the rules gate before batch continuation',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'proof-45596-'));
    const failures: string[] = [];
    const check = (claim: string, pass: boolean, detail: string) => {
      ctx.recorder.event('done-when', { claim, pass, detail, source: 'synthetic' });
      if (!pass) failures.push(`${claim}: ${detail}`);
    };
    try {
      async function runCase(mode: 'red' | 'green' | 'fix') {
        let dirty = true, rulesRuns = 0, fixed = false;
        let file = 'export const x = 1;   \n';
        const pushes: string[] = [];
        const head = 'a'.repeat(40);
        const fixedHead = 'b'.repeat(40);
        const host: ChildHarnessHost = {
          git(_cwd, args) {
            if (args[0] === 'worktree' && args[1] === 'add') { mkdirSync(args[4]!, { recursive: true }); return ''; }
            if (args[0] === 'worktree' && args[1] === 'remove') { rmSync(args.at(-1)!, { recursive: true, force: true }); return ''; }
            if (args[0] === 'rev-parse') return `${fixed ? fixedHead : head}\n`;
            if (args[0] === 'status') return dirty ? ' M src/x.ts\n' : '';
            if (args.includes('commit')) { dirty = false; return ''; }
            if (args[0] === 'rev-list') return args[1] === '--count' ? '1\n' : '';
            if (args[0] === 'push') { pushes.push(args.at(-1)!); return ''; }
            if (args[0] === 'symbolic-ref') return 'origin/main\n';
            return '';
          },
          start() {
            const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };
            child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
            child.kill = () => { setTimeout(() => child.emit('close', 143), 1); return true; };
            queueMicrotask(() => child.emit('spawn'));
            return child as unknown as ChildProcess;
          },
          rssBytes: () => null, prExists: () => true,
          openDraftPr: () => 'https://github.com/o/r/pull/50005',
          rulesGateOps: () => ({
            git(args) {
              if (args[0] === 'merge-base') return { status: 0, stdout: 'base\n', stderr: '' };
              if (args[0] === 'diff' && args[1] === '--check' && mode === 'fix' && !fixed) return { status: 2, stdout: 'src/worker/x.ts:1: trailing whitespace.\n+export const x = 1;   \n', stderr: '' };
              if (args[0] === 'diff' && args[1] !== '--check') return { status: 0, stdout: 'diff --git a/src/worker/x.ts b/src/worker/x.ts\nnew file mode 100644\n--- /dev/null\n+++ b/src/worker/x.ts\n@@ -0,0 +1 @@\n+export const x = 1;   \n', stderr: '' };
              if (args.includes('commit')) fixed = true;
              if (args[0] === 'rev-parse') return { status: 0, stdout: `${fixedHead}\n`, stderr: '' };
              if (args[0] === 'push') pushes.push(args.at(-1)!);
              return { status: 0, stdout: '', stderr: '' };
            },
            rulesTest() { rulesRuns++; return mode === 'red' ? { code: 1, out: '(fail) rules contract > unexpected rule [1ms]\n' } : { code: 0, out: 'pass' }; },
            read: () => file, write: (_path, text) => { file = text; },
          }),
        };
        const driverPolicy = loadWorkerFleetPolicy().drivers['child-harness']!;
        const driver = createChildHarnessFleetDriver(host, { afterDone: null, stopGraceMs: 1, shipToHqPolicy: null });
        const fleet: RunFleetBatchInput['fleet'] = {
          async spawn(req) { const s = await driver.spawn(req, driverPolicy, () => {}); return { ok: true, workerId: s.ref, driver: 'child-harness', selection: null }; },
          async stop(id, reason) { await driver.stop(id, reason); return { ok: true, detail: 'stopped' }; },
          async collect(id) {
            const c = await driver.collect(id, driverPolicy, 'failed');
            return { workerId: id, state: c.result ? 'failed' : 'working', final: !!c.result, result: c.result ?? null, tail: null, cleanup: null };
          },
        };
        const policy: FleetBatchPolicy = { capsuleRssMb: 450, testPeakMb: 3100, osReserveMb: 4096, cpuPerCapsule: 1, pollMs: 1, goalTimeoutMin: 3, refuseLocalOnHq: true };
        let clock = 0;
        const batch = await runFleetBatch({ goals: [{ id: 'CELL-A', goal: 'work' }], kind: 'child-harness', fleet, params: { repo: root, runtime: 'eln' },
          host: { hostname: 'laptop', totalRamMb: 16384, freeRamMb: 16384, cpus: 16, load1: 0 }, policy,
          sleep: async () => { await new Promise(resolve => setTimeout(resolve, 2)); }, now: () => (clock += 60000) });
        return { envelope: batch.envelopes[0]!, rulesRuns, pushes, head, fixedHead, file };
      }
      const red = await runCase('red');
      check('C1.gate-ran', red.rulesRuns > 0 && red.pushes.length === 1, JSON.stringify(red));
      check('U1.red-in-result', red.envelope.state === 'continue' && red.envelope.summary.includes('rules-gate red (#50005)') && red.envelope.summary.includes(`CHILD_RESULT CELL-A pr=50005 head=${red.head}`), JSON.stringify(red.envelope));
      const green = await runCase('green');
      check('E1.green-continues', green.rulesRuns === 1 && green.envelope.state === 'continue' && green.envelope.summary.includes(`CHILD_RESULT CELL-A pr=50005 head=${green.head}`) && !green.envelope.summary.includes('rules-gate red'), JSON.stringify(green));
      const fix = await runCase('fix');
      check('C1.autofix-pinned', fix.rulesRuns === 2 && fix.pushes.length === 2 && fix.file === 'export const x = 1;\n' && fix.envelope.summary.includes('rules-gate green after autofix') && fix.envelope.summary.includes(`CHILD_RESULT CELL-A pr=50005 head=${fix.fixedHead}`), JSON.stringify(fix));
      return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
    } finally { rmSync(root, { force: true, recursive: true }); }
  },
}];
