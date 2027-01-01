// SUBAGENT-VERB-VERIFY-L2B-TEST — real captain entry, synthetic L2b workspace and test process.
// The port below is only the outside device: captainCodeStart and startVerifyTests are the product path.
import { readdirSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { captainCodeStart, type CaptainCodePorts } from '../../../kit/elan-organ/captain-code.js';
import type { LiveElanRequest } from '../../../kit/elan-organ/live.js';
import type { VerifyTestRow, VerifyTestWorkspacePort } from '../../../kit/elan-organ/verify-test-workspace.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

type Mode = 'pass' | 'crash' | 'flaky';
type CaseResult = {
  readonly mode: Mode;
  readonly verdict: 'done' | 'failed';
  readonly runs: number;
  readonly releases: number;
  readonly retries: number;
  readonly residue: number;
  readonly isolation: string;
  readonly rows: readonly VerifyTestRow[];
};

const BASE = 'a'.repeat(40);
const TEST_ARGV = [process.execPath, 'test', 'synthetic.test.ts'] as const;
const refuse = () => { throw Error('Unexpected non-verify dispatch'); };

async function runCase(ctx: SimWorldScenarioContext, mode: Mode): Promise<CaseResult> {
  const root = join(ctx.universeRoot, `subagent-verb-verify-l2b-${mode}`);
  const workspace = join(root, 'throwaway-l2b');
  const tree = join(workspace, 'tree');
  mkdirSync(root, { recursive: true });
  const rows: VerifyTestRow[] = [];
  let runs = 0;
  let releases = 0;
  let isolation = 'unknown';

  const request: LiveElanRequest = {
    organ: 'fixture-organ', lease: `fixture-${mode}`, role: 'verify', template: 'fixture-template',
    brain: { route: 'fixture', family: 'fixture', channel: 'native', model: 'fixture', declared: null, grade: null, skipped: [] },
    goal: 'Run synthetic L2b verification', lane: null,
    units: [{ id: `fixture-verify-${mode}`, goal: 'Run synthetic L2b verification', verb: 'verify', base: BASE, testArgv: TEST_ARGV }],
  };

  const port: VerifyTestWorkspacePort = {
    async acquire({ lease }) {
      mkdirSync(tree, { recursive: true });
      writeFileSync(join(tree, 'synthetic.test.ts'), "import { expect, test } from 'bun:test'; test('synthetic', () => expect(2 + 2).toBe(4));\n");
      isolation = 'L2b';
      return { id: lease, cwd: tree, isolation: 'L2b' };
    },
    async run(lease, argv, signal) {
      runs++;
      writeFileSync(join(lease.cwd, `attempt-${runs}.output`), 'throwaway test output');
      const crash = mode === 'crash';
      const flaky = mode === 'flaky' && runs === 1;
      const command = crash
        ? [process.execPath, '-e', "process.kill(process.pid, 'SIGKILL')"]
        : flaky ? [process.execPath, '-e', 'process.exit(1)'] : [...argv];
      const child = Bun.spawn(command, { cwd: lease.cwd, env: { ...process.env }, stdout: 'ignore', stderr: 'ignore' });
      const abort = () => child.kill();
      signal.addEventListener('abort', abort, { once: true });
      try {
        const exitCode = await child.exited;
        if (crash) throw Error('Synthetic test process died mid-test');
        return { exitCode, flaky };
      } finally {
        signal.removeEventListener('abort', abort);
      }
    },
    async release() {
      releases++;
      rmSync(workspace, { recursive: true, force: true });
      return { remaining: readdirSync(root).length };
    },
    record(row) {
      rows.push(row);
      ctx.recorder.event('verify-test.row', { ...row });
    },
  };

  const ports: CaptainCodePorts = {
    code: () => false,
    source: () => ({ branch: 'fixture', base: BASE }),
    room: () => ({ slots: {}, skipped: [] }),
    localHost: 'fixture',
    remote: { leaseMs: 1, ready: refuse, run: refuse },
    sleep: async () => {},
    verifyWorkspace: port,
  };

  try {
    const handle = await captainCodeStart(refuse, ports)(request);
    if ('refused' in handle) throw Error(handle.refused);
    const result = await handle.done;
    const retries = rows.filter(row => row.event === 'retry').length;
    const residue = readdirSync(root).length;
    const observed = { mode, verdict: result.verdict, runs, releases, retries, residue, isolation };
    ctx.recorder.event('verify-test.case', observed);
    return { ...observed, rows };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUBAGENT-VERB-VERIFY-L2B-TEST',
  title: 'Verify L2b test workspace isolation, crash GC, and one retry at the real captain entry',
  async run(ctx) {
    ctx.recorder.step('Enter verification through captainCodeStart with a synthetic workspace port');
    const pass = await runCase(ctx, 'pass');
    ctx.recorder.step('Crash the test process mid-test and inspect release and residue');
    const crash = await runCase(ctx, 'crash');
    ctx.recorder.step('Return one flaky failure and verify exactly one retry');
    const flaky = await runCase(ctx, 'flaky');

    const checks = [
      {
        name: 'pass uses a throwaway L2b tree and leaves zero residue',
        ok: pass.verdict === 'done' && pass.isolation === 'L2b' && pass.runs === 1 && pass.releases === 1 && pass.residue === 0,
        observed: pass,
      },
      {
        name: 'a mid-test crash is failed and reclaimed by release with zero residue',
        ok: crash.verdict === 'failed' && crash.runs === 1 && crash.releases === 1 && crash.residue === 0
          && crash.rows.some(row => row.event === 'failed'),
        observed: crash,
      },
      {
        name: 'a flaky test retries exactly once and then completes',
        ok: flaky.verdict === 'done' && flaky.runs === 2 && flaky.releases === 1 && flaky.retries === 1
          && flaky.rows.filter(row => row.event === 'retry').length === 1 && flaky.residue === 0,
        observed: flaky,
      },
    ] as const;
    for (const check of checks) ctx.recorder.event('done-when', check);
    const failed = checks.find(check => !check.ok);
    return failed ? simWorldFailure(failed.name, JSON.stringify(failed.observed)) : { ok: true };
  },
}];
